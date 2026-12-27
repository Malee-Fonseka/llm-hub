import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HubFrameInput } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startConnector, type RunningConnector } from "../src/connector.js";
import { HistoryRecorder, PRUNE_EVERY_MS, READ_EVERY_MS } from "../src/history/recorder.js";
import { BUCKET_MS, HistoryStore, KEEP_MS, type RequestEnd } from "../src/history/store.js";
import type { GpuReading } from "../src/metrics/nvidia-smi.js";
import {
  captureLogger,
  PAGE_DIR,
  contentLine,
  FAST,
  finalLine,
  NVIDIA_SMI_LINE,
  startFakeHub,
  startFakeOllama,
  testConfig,
  writeLines,
  type FakeHub,
  type FakeOllama,
} from "./helpers.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "llm-hub-history-"));
  file = join(dir, "history.db");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** Reads the file like another program would, also while it is open. */
function rows(sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const requests = () => rows("SELECT * FROM requests ORDER BY id");
const peaks = () => rows("SELECT * FROM gpu_peaks ORDER BY bucket_at");

const END: RequestEnd = {
  model: "qwen3:1.7b",
  outcome: "stop",
  promptTokens: 12,
  completionTokens: 3,
  firstTokenMs: 40,
  totalMs: 900,
  loadMs: 10,
};
const NOW = 1_800_000_000_000;

describe("the file", () => {
  it("keeps requests when it is opened again", () => {
    const first = HistoryStore.open(file);
    first.addRequest(NOW, END);
    first.close();
    const second = HistoryStore.open(file);
    second.addRequest(NOW + 1, { ...END, outcome: "cancelled", promptTokens: null });
    second.close();
    expect(requests()).toEqual([
      {
        id: 1,
        ended_at: NOW,
        model: "qwen3:1.7b",
        outcome: "stop",
        prompt_tokens: 12,
        completion_tokens: 3,
        first_token_ms: 40,
        total_ms: 900,
        load_ms: 10,
      },
      expect.objectContaining({ id: 2, outcome: "cancelled", prompt_tokens: null }),
    ]);
  });

  it("keeps the highest values of each 5 minutes, and a value that is missing hides none", () => {
    const store = HistoryStore.open(file);
    const start = Math.floor(NOW / BUCKET_MS) * BUCKET_MS;
    store.addReading(start, { utilPct: 80, vramUsedMb: 1000, vramTotalMb: 4096, tempC: 50.5 });
    store.addReading(start + 60_000, { utilPct: 20, vramUsedMb: 1700, powerW: 30 });
    store.addReading(start + BUCKET_MS - 1, { tempC: 61 });
    store.addReading(start + BUCKET_MS, { utilPct: 1 });
    store.close();
    const none = { vram_used_mb: null, vram_total_mb: null, temp_c: null, power_w: null };
    expect(peaks()).toEqual([
      {
        bucket_at: start,
        util_pct: 80,
        vram_used_mb: 1700,
        vram_total_mb: 4096,
        temp_c: 61,
        power_w: 30,
      },
      { bucket_at: start + BUCKET_MS, util_pct: 1, ...none },
    ]);
  });

  it("deletes what is older than 30 days, and the oldest requests above the limit", () => {
    const store = HistoryStore.open(file);
    for (const at of [NOW - KEEP_MS - 1, NOW - KEEP_MS, NOW - 2, NOW - 1, NOW]) {
      store.addRequest(at, END);
    }
    store.addReading(NOW - KEEP_MS - BUCKET_MS, { utilPct: 1 });
    store.addReading(NOW, { utilPct: 2 });
    store.prune(NOW);
    expect(requests().map((r) => r.ended_at)).toEqual([NOW - KEEP_MS, NOW - 2, NOW - 1, NOW]);
    expect(peaks().map((r) => r.util_pct)).toEqual([2]);
    store.prune(NOW, 3);
    expect(requests().map((r) => r.ended_at)).toEqual([NOW - 2, NOW - 1, NOW]);
    store.close();
  });
});

describe("HistoryRecorder", () => {
  let recorder: HistoryRecorder | undefined;
  afterEach(() => {
    recorder?.stop();
    recorder = undefined;
  });
  const start = (
    read: () => Promise<GpuReading | undefined> = () => Promise.resolve(undefined),
  ) => {
    const { log, lines } = captureLogger();
    recorder = new HistoryRecorder({ file, gpu: { read }, log });
    recorder.start();
    const warnings = () =>
      lines
        .map((line) => JSON.parse(line) as { level: number; msg: string })
        .filter(({ level }) => level >= 40)
        .map(({ msg }) => msg);
    return { recorder, warnings, lines };
  };

  it("reads the card itself, but not when a report to the hub just did", () => {
    vi.useFakeTimers();
    const read = vi.fn(() => Promise.resolve(undefined));
    const { recorder } = start(read);
    vi.advanceTimersByTime(READ_EVERY_MS);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(READ_EVERY_MS - 1_000);
    recorder.reading({ utilPct: 5 });
    vi.advanceTimersByTime(1_000);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(READ_EVERY_MS);
    expect(read).toHaveBeenCalledTimes(2);
    recorder.stop();
    vi.advanceTimersByTime(10 * READ_EVERY_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("deletes old rows while it runs", () => {
    vi.useFakeTimers({ now: NOW });
    const { recorder } = start();
    recorder.request(END);
    vi.setSystemTime(NOW + KEEP_MS - PRUNE_EVERY_MS / 2);
    vi.advanceTimersByTime(PRUNE_EVERY_MS);
    expect(requests()).toEqual([]);
  });

  it.each([
    ["not a database", "this is no database. ".repeat(500)],
    ["cut off", undefined],
  ])("puts a file aside that is %s, and starts a new one", (_, content) => {
    if (content === undefined) {
      const store = HistoryStore.open(file);
      for (let n = 0; n < 500; n++) store.addRequest(n, END);
      store.close();
      writeFileSync(file, readFileSync(file).subarray(0, 9_000));
    } else {
      writeFileSync(file, content);
    }
    const before = readFileSync(file);
    writeFileSync(`${file}.broken`, "an earlier one");
    const { recorder, warnings } = start();
    recorder.request(END);
    expect(requests()).toHaveLength(1);
    expect(readFileSync(`${file}.broken`).equals(before)).toBe(true);
    expect(warnings()).toEqual([
      "the history file was damaged; it is kept as .broken and a new one started",
    ]);
  });

  it("leaves a file of a newer version alone", () => {
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE later (a); PRAGMA user_version = 2");
    db.close();
    const { recorder, warnings } = start();
    recorder.request(END);
    recorder.reading({ utilPct: 1 });
    recorder.stop();
    expect(rows("SELECT name FROM sqlite_master")).toEqual([{ name: "later" }]);
    expect(rows("PRAGMA user_version")).toEqual([{ user_version: 2 }]);
    expect(warnings()).toEqual(["the history file is from a newer version; storing no history"]);
  });

  it("tries again when the folder was missing", () => {
    vi.useFakeTimers({ now: NOW });
    file = join(dir, "later", "history.db");
    const { recorder, warnings } = start();
    recorder.request(END);
    vi.advanceTimersByTime(PRUNE_EVERY_MS);
    mkdirSync(join(dir, "later"));
    vi.advanceTimersByTime(PRUNE_EVERY_MS);
    recorder.request(END);
    expect(requests()).toHaveLength(1);
    expect(warnings()).toEqual(["could not open the history file; storing no history"]);
  });

  it("warns once while nothing can be written, and goes on afterwards", () => {
    const { recorder, warnings, lines } = start();
    // Another program that holds the file has the same effect as a full disk: every write fails.
    const other = new DatabaseSync(file);
    other.exec("BEGIN IMMEDIATE");
    recorder.request(END);
    recorder.request(END);
    recorder.reading({ utilPct: 1 });
    other.exec("ROLLBACK");
    other.close();
    recorder.request(END);
    expect(requests()).toHaveLength(1);
    expect(warnings()).toEqual(["could not write to the history file; answers are not affected"]);
    expect(lines.join("")).toContain("the history is stored again");
  });
});

describe("the connector", () => {
  let hub: FakeHub;
  let ollama: FakeOllama;
  let connector: RunningConnector;
  let lines: string[];

  const start = (
    nvidiaSmi: () => Promise<string> = () => Promise.resolve(NVIDIA_SMI_LINE),
    retryMs = 10,
  ) => {
    const captured = captureLogger();
    ({ lines } = captured);
    connector = startConnector(
      { ...testConfig(hub.url, ollama.url), historyFile: file, parallelRequests: 2 },
      {
        log: captured.log,
        clientOptions: {
          timings: { ...FAST, backoff: { ...FAST.backoff, baseMs: retryMs, capMs: retryMs } },
          random: () => 0.5,
        },
        pageDir: PAGE_DIR,
        minReportGapMs: 0,
        runNvidiaSmi: nvidiaSmi,
      },
    );
  };
  beforeEach(async () => {
    hub = await startFakeHub();
    ollama = await startFakeOllama();
  });
  afterEach(async () => {
    connector.shutdown("test-end");
    await connector.done;
    await hub.close();
    await ollama.close();
  });

  const id = (n: number) => `0193b7f2-6c1e-7a3b-8c4d-${String(n).padStart(12, "0")}`;
  const ask = (n: number, model = "qwen3:1.7b"): HubFrameInput => ({
    type: "inference.request",
    id: id(n),
    payload: {
      model,
      messages: [{ role: "user", content: "my PROMPT-TEXT" }],
      options: { maxTokens: 16, numCtx: 4096 },
      keepAlive: "5m",
    },
  });

  it("writes one row for every end, two at once included, and no text", async () => {
    ollama.chat = async ({ body, response, aborted }) => {
      const { model } = body as { model: string };
      if (model === "missing:1b") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "model ERROR-TEXT not found" }));
      } else if (model === "slow:1b") {
        response.writeHead(200, { "content-type": "application/x-ndjson" });
        response.write(`${JSON.stringify(contentLine("ANSWER-TEXT"))}\n`);
        await aborted;
      } else {
        await writeLines(response, [contentLine("", "THOUGHT-TEXT"), finalLine()]);
      }
    };
    start();
    const c = await hub.connections.next();
    await c.accept();
    c.send(ask(1, "slow:1b"));
    c.send(ask(2));
    await c.nextOf("inference.done");
    c.send(ask(3, "missing:1b"));
    await c.nextOf("inference.error");
    c.send({ type: "inference.cancel", id: id(1), payload: { reason: "client_disconnected" } });
    await c.nextOf("inference.done");
    c.send(ask(4, "slow:1b"));
    // Its first words have arrived, so nothing is on the way when the connection ends.
    while ((await c.nextOf("inference.delta")).id !== id(4));
    connector.shutdown("test");
    await connector.done;
    // Closed cleanly: everything is in the one file. Reading it below adds SQLite's own two.
    expect(readdirSync(dir)).toEqual(["history.db"]);

    const unknown = { prompt_tokens: null, completion_tokens: null, load_ms: null };
    const some = expect.any(Number) as number;
    expect(requests()).toMatchObject([
      {
        model: "qwen3:1.7b",
        outcome: "stop",
        prompt_tokens: 12,
        completion_tokens: 3,
        first_token_ms: some,
        total_ms: some,
        load_ms: 10,
      },
      { model: "missing:1b", outcome: "MODEL_NOT_FOUND", first_token_ms: null, ...unknown },
      { model: "slow:1b", outcome: "cancelled", first_token_ms: some, ...unknown },
      { model: "slow:1b", outcome: "disconnected", first_token_ms: some, ...unknown },
    ]);
    expect(peaks()).toMatchObject([{ vram_total_mb: 4096, temp_c: 41.97 }]);
    expect(readFileSync(file).toString("latin1")).not.toMatch(/-TEXT/);
  });

  it("reads the card also while the hub cannot be reached", async () => {
    hub.rejectStatus = 503;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: NOW });
    let load = 10;
    // Each attempt to connect reads the card too, so there is only one attempt.
    start(() => Promise.resolve(NVIDIA_SMI_LINE.replace(", 0,", `, ${String(load)},`)), 60_000);
    await vi.waitFor(() => {
      expect(peaks()).toMatchObject([{ util_pct: 10 }]);
    });
    load = 77;
    vi.advanceTimersByTime(READ_EVERY_MS);
    await vi.waitFor(() => {
      expect(peaks()).toMatchObject([{ util_pct: 77 }]);
    });
    expect(hub.attempts).toHaveLength(1);
  });

  it("answers also when no history can be stored", async () => {
    file = join(dir, "missing", "history.db");
    start();
    const c = await hub.connections.next();
    await c.accept();
    c.send(ask(1));
    expect(await c.nextOf("inference.done", "inference.error")).toMatchObject({
      type: "inference.done",
      id: id(1),
    });
    expect(lines.join("")).toContain("could not open the history file");
  });
});
