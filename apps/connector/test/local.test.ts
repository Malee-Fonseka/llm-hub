import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import { startConnector, type RunningConnector } from "../src/connector.js";
import type { Charts } from "../src/history/charts.js";
import { HistoryStore, type RequestEnd } from "../src/history/store.js";
import { LiveFeed, MAX_ERRORS, RecentErrors, type LiveState } from "../src/local/live.js";
import { loadPage, type Page } from "../src/local/page.js";
import {
  CHARTS_KEPT_MS,
  LOCAL_HEADERS,
  MAX_UNREAD_BYTES,
  MAX_WATCHERS,
  startLocalServer,
  type LocalServer,
} from "../src/local/server.js";
import {
  captureLogger,
  PAGE_DIR,
  contentLine,
  FAST,
  NVIDIA_SMI_LINE,
  startFakeHub,
  startFakeOllama,
  testConfig,
  TOKEN,
  type FakeHub,
  type FakeOllama,
} from "./helpers.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const EMPTY: Charts = {
  from: 0,
  to: DAY,
  stepMs: HOUR,
  gpuStepMs: 300_000,
  tokens: [],
  firstToken: [],
  gpu: [],
};

const PAGE: Page = new Map([
  ["/", { type: "text/html; charset=utf-8", body: Buffer.from("<p>the page</p>") }],
  ["/page.js", { type: "text/javascript; charset=utf-8", body: Buffer.from("// the script") }],
]);

let servers: LocalServer[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
  vi.useRealTimers();
});

/** A server without a connector. `big` makes every update larger. */
async function serve(
  options: { charts?: () => Charts | undefined; big?: string; page?: Page } = {},
) {
  const { log, lines } = captureLogger();
  const gpu = vi.fn(() => Promise.resolve({ utilPct: 5 }));
  let now = 1_000;
  const live = new LiveFeed({
    gpu,
    loaded: () => Promise.resolve([]),
    now: () => ({
      at: 1,
      hub: { state: "connecting", since: 1 },
      running: [],
      errors:
        options.big === undefined
          ? []
          : [{ at: 1, source: "request", code: options.big, count: 1 }],
    }),
    everyMs: 10,
  });
  const charts = vi.fn(options.charts ?? (() => EMPTY));
  const server = startLocalServer({
    port: 0,
    address: "127.0.0.1",
    live,
    charts,
    page: options.page ?? PAGE,
    log,
    now: () => now,
  });
  servers.push(server);
  const port = (await server.listening) ?? 0;
  return {
    server,
    port,
    live,
    gpu,
    charts,
    lines,
    url: `http://127.0.0.1:${String(port)}`,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** Sends exactly these lines: `fetch` would not send a foreign `Host`. */
function raw(port: number, lines: string[]): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    let text = "";
    socket.setTimeout(500, () => socket.destroy());
    socket.on("data", (part: Buffer) => (text += part.toString("utf8")));
    socket.on("error", reject);
    socket.on("close", () => {
      resolve({ status: Number(text.split(" ")[1]), text });
    });
  });
}

/** Reads `/live` until `until` is true, and returns every update. */
async function watch(url: string, until: (state: LiveState) => boolean): Promise<LiveState[]> {
  const response = await fetch(`${url}/live`);
  expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  const states: LiveState[] = [];
  let text = "";
  if (response.body === null) throw new Error("no body");
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    text += part;
    for (let end = text.indexOf("\n\n"); end !== -1; end = text.indexOf("\n\n")) {
      const state = JSON.parse(text.slice("data: ".length, end)) as LiveState;
      text = text.slice(end + 2);
      states.push(state);
      if (until(state)) return states;
    }
  }
  throw new Error("the stream ended");
}

describe("who may read", () => {
  const get = (path: string, host: string, ...more: string[]) => [
    `GET ${path} HTTP/1.1`,
    `Host: ${host}`,
    "Connection: close",
    ...more,
  ];

  it.each(["localhost", "127.0.0.1", "[::1]"])("this PC as %s", async (name) => {
    const { port } = await serve();
    const host = `${name}:${String(port)}`;
    for (const more of [
      [],
      ["Sec-Fetch-Site: same-origin"],
      ["Sec-Fetch-Site: none"],
      [`Origin: http://${host}`],
    ]) {
      expect((await raw(port, get("/history?days=1", host, ...more))).status).toBe(200);
    }
  });

  it.each<[string, (port: string) => string[]]>([
    ["a foreign name for this PC", (p) => get("/history?days=1", `evil.test:${p}`)],
    [
      "a name that begins like a local one",
      (p) => get("/history?days=1", `localhost.evil.test:${p}`),
    ],
    ["another port in the name", () => get("/history?days=1", "localhost:1")],
    ["no port in the name", () => get("/history?days=1", "localhost")],
    ["an address of this PC in the network", (p) => get("/history?days=1", `192.168.1.20:${p}`)],
    ["a second name", (p) => get("/history?days=1", `localhost:${p}`, "Host: evil.test")],
    ["no name, as old HTTP allows", () => ["GET /history?days=1 HTTP/1.0"]],
    [
      "another website",
      (p) => get("/history?days=1", `localhost:${p}`, "Origin: https://evil.test"),
    ],
    [
      "a page on another port of this PC",
      (p) => get("/history?days=1", `localhost:${p}`, "Origin: http://localhost:1"),
    ],
    [
      "a page without an origin of its own",
      (p) => get("/history?days=1", `localhost:${p}`, "Origin: null"),
    ],
    [
      "a request that the browser calls cross-site",
      (p) => get("/history?days=1", `localhost:${p}`, "Sec-Fetch-Site: cross-site"),
    ],
    [
      "a request that the browser calls same-site",
      (p) => get("/live", `localhost:${p}`, "Sec-Fetch-Site: same-site"),
    ],
  ])("not %s", async (_, lines) => {
    const { port, gpu, charts } = await serve();
    const { status, text } = await raw(port, lines(String(port)));
    expect(status).toBe(403);
    expect(text).toContain('"code":"forbidden"');
    expect(text.toLowerCase()).not.toContain("access-control-");
    expect(gpu).not.toHaveBeenCalled();
    expect(charts).not.toHaveBeenCalled();
  });

  it.each(["POST", "PUT", "DELETE", "OPTIONS", "HEAD"])("nothing but GET: %s", async (method) => {
    const { url } = await serve();
    const response = await fetch(`${url}/history?days=1`, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("every answer has the security headers", async () => {
    const { url, port } = await serve();
    for (const path of ["/history?days=1", "/history?days=2", "/live", "/", "/page.js", "/no"]) {
      const response = await fetch(url + path);
      for (const [name, value] of Object.entries(LOCAL_HEADERS)) {
        expect(response.headers.get(name)).toBe(value);
      }
      await response.body?.cancel();
    }
    const { text } = await raw(port, get("/", "evil.test"));
    expect(text).toContain("Content-Security-Policy: default-src 'self'; ");
  });
});

describe("the page", () => {
  /** What Chrome sends when somebody follows a link on another website. */
  const LINK = [
    "Sec-Fetch-Site: cross-site",
    "Sec-Fetch-Mode: navigate",
    "Sec-Fetch-Dest: document",
  ];
  const get = (port: number, path: string, more: string[]) =>
    raw(port, [
      `GET ${path} HTTP/1.1`,
      `Host: localhost:${String(port)}`,
      "Connection: close",
      ...more,
    ]);

  it("comes with its script, each with its type", async () => {
    const { url } = await serve();
    for (const [path, { type, body }] of PAGE) {
      const response = await fetch(url + path);
      expect(response.headers.get("content-type")).toBe(type);
      expect(await response.text()).toBe(body.toString());
    }
    expect((await fetch(`${url}/index.html`)).status).toBe(404);
    expect((await fetch(`${url}/page.js/../../package.json`)).status).toBe(404);
  });

  it("opens from a link on another website", async () => {
    const { port } = await serve();
    for (const path of ["/", "/?from=mail"]) {
      const { status, text } = await get(port, path, LINK);
      expect(status).toBe(200);
      expect(text).toContain("<p>the page</p>");
    }
  });

  it.each(["/live", "/history?days=1", "/page.js", "/no", "//", "/live?/"])(
    "a link on another website does not open %s",
    async (path) => {
      const { port, gpu, charts } = await serve();
      expect((await get(port, path, LINK)).status).toBe(403);
      expect(gpu).not.toHaveBeenCalled();
      expect(charts).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a frame", ["Sec-Fetch-Mode: navigate", "Sec-Fetch-Dest: iframe"]],
    ["a script", ["Sec-Fetch-Mode: no-cors", "Sec-Fetch-Dest: script"]],
    ["a request", ["Sec-Fetch-Mode: cors", "Sec-Fetch-Dest: empty"]],
    ["a form", ["Origin: https://evil.test", ...LINK.slice(1)]],
    ["nothing that says what it is", []],
  ])("another website does not get it as %s", async (_, more) => {
    const { port } = await serve();
    expect((await get(port, "/", ["Sec-Fetch-Site: cross-site", ...more])).status).toBe(403);
  });

  it("a foreign name does not get it either", async () => {
    const { port } = await serve();
    const lines = ["GET / HTTP/1.1", `Host: evil.test:${String(port)}`, ...LINK];
    expect((await raw(port, [...lines, "Connection: close"])).status).toBe(403);
  });

  it("is missing without a build, and the log does not name the folder", () => {
    const folder = mkdtempSync(join(tmpdir(), "llm-hub-page-"));
    try {
      const { log, lines } = captureLogger();
      writeFileSync(join(folder, "index.html"), "only a part");
      expect(loadPage(folder, log).size).toBe(0);
      expect(lines.join("")).toContain("the local page is not built");
      expect(lines.join("")).not.toContain("llm-hub-page-");
      for (const file of ["page.js", "page.css"]) writeFileSync(join(folder, file), file);
      expect([...loadPage(folder, log).keys()]).toEqual(["/", "/page.js", "/page.css"]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe("the built page", () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "llm-hub-page-"));
    const command = packageJson.scripts["build:page"].replace(
      "--outdir=dist/page",
      `"--outdir=${folder.replaceAll("\\", "/")}"`,
    );
    expect(command).toContain("llm-hub-page-");
    const bin = join(process.cwd(), "node_modules/.bin");
    const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
    execSync(command, { env: { ...process.env, PATH: path, Path: path } });
  });
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("has everything it needs, and nothing from another address", () => {
    const { log, lines } = captureLogger();
    const page = loadPage(folder, log);
    expect(lines).toEqual([]);
    const text = (path: string) => page.get(path)?.body.toString() ?? "";
    const html = text("/");
    expect([...html.matchAll(/(?:src|href)="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "data:,",
      "/page.css",
      "/page.js",
    ]);
    expect(html).not.toMatch(/<script(?! src=)|<style|\son\w+=/); // the CSP refuses them
    expect(text("/page.css")).not.toMatch(/url\(|@import/);
    const addresses = text("/page.js").match(/\w+:\/\/[^"'`]*/g) ?? [];
    expect(new Set(addresses)).toEqual(new Set(["http://www.w3.org/2000/svg"])); // only a name
  });

  it("is what the connector serves", async () => {
    const { url } = await serve({ page: loadPage(folder, captureLogger().log) });
    expect(await (await fetch(url)).text()).toContain("<title>llm-hub on this PC</title>");
    expect(await (await fetch(`${url}/page.js`)).text()).toContain("EventSource");
    expect((await fetch(`${url}/page.css`)).headers.get("content-type")).toContain("text/css");
  });
});

describe("/history", () => {
  it("wants a known number of days and a time zone that exists", async () => {
    const { url, charts } = await serve();
    const status = async (query: string) => (await fetch(`${url}/history${query}`)).status;
    for (const query of ["", "?days=2", "?days=constructor", "?days=1&offset=900"]) {
      expect(await status(query)).toBe(400);
    }
    expect(await status("?days=1&offset=x")).toBe(400);
    expect(await status("?days=1&offset=1.5")).toBe(400);
    expect(charts).not.toHaveBeenCalled();
    expect(await status("?days=30&offset=-570")).toBe(200);
    expect(charts).toHaveBeenLastCalledWith(30, -570);
    expect(await status("?days=7")).toBe(200);
    expect(charts).toHaveBeenLastCalledWith(7, 0);
  });

  it("adds up once a minute at most", async () => {
    const { url, charts, advance } = await serve();
    const read = async () => (await fetch(`${url}/history?days=30`)).json();
    expect(await read()).toEqual(EMPTY);
    advance(CHARTS_KEPT_MS - 1);
    expect(await read()).toEqual(EMPTY);
    expect(charts).toHaveBeenCalledTimes(1);
    advance(1);
    await read();
    expect(charts).toHaveBeenCalledTimes(2);
  });

  it("says when there is none, and does not keep that", async () => {
    const { url, charts } = await serve({ charts: () => undefined });
    for (let n = 0; n < 2; n++) {
      const response = await fetch(`${url}/history?days=1`);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: "no_history" } });
    }
    expect(charts).toHaveBeenCalledTimes(2);
  });
});

describe("/live", () => {
  it("reads the card once for all viewers, and not at all without one", async () => {
    const { url, live, gpu } = await serve();
    const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
    await pause();
    expect(gpu).not.toHaveBeenCalled();
    let updates = 0;
    await Promise.all([1, 2, 3].map(() => watch(url, ({ gpu }) => gpu !== null && ++updates > 15)));
    // Three viewers with an update each: far fewer reads than updates.
    expect(gpu.mock.calls.length).toBeLessThan(updates);
    await vi.waitFor(() => {
      expect(live.size).toBe(0);
    });
    const before = gpu.mock.calls.length;
    await pause();
    expect(gpu).toHaveBeenCalledTimes(before);
  });

  it("has a limit of viewers, and a place is free again after one leaves", async () => {
    const { url, live } = await serve();
    const open = await Promise.all(
      Array.from({ length: MAX_WATCHERS }, () => fetch(`${url}/live`)),
    );
    expect(open.every(({ status }) => status === 200)).toBe(true);
    const refused = await fetch(`${url}/live`);
    expect(refused.status).toBe(503);
    await refused.text();
    await open[0]?.body?.cancel();
    await vi.waitFor(() => {
      expect(live.size).toBe(MAX_WATCHERS - 1);
    });
    const next = await fetch(`${url}/live`);
    expect(next.status).toBe(200);
    for (const { body } of [...open.slice(1), next]) await body?.cancel();
  });

  it("drops a viewer that does not read", async () => {
    const { port, live } = await serve({ big: "x".repeat(MAX_UNREAD_BYTES / 4) });
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(`GET /live HTTP/1.1\r\nHost: localhost:${String(port)}\r\n\r\n`);
      socket.pause();
    });
    socket.on("error", () => undefined);
    await vi.waitFor(() => {
      expect(live.size).toBe(1);
    });
    await vi.waitFor(
      () => {
        expect(live.size).toBe(0);
      },
      { timeout: 4_000 },
    );
    socket.destroy();
  });

  it("goes on with what is known while a reader hangs", async () => {
    const live = new LiveFeed({
      gpu: () => new Promise(() => undefined),
      loaded: () => Promise.resolve([{ name: "qwen3:1.7b", vramMb: 1700 }]),
      now: () => ({
        at: 1,
        hub: { state: "connected", since: 1 },
        running: [],
        errors: [],
      }),
      everyMs: 5,
    });
    const states: LiveState[] = [];
    const stop = live.watch((state) => states.push(state));
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThan(3);
    });
    stop();
    expect(states.at(-1)).toMatchObject({ gpu: null, loaded: [{ vramMb: 1700 }] });
  });

  it("keeps the last errors, and counts the same one", () => {
    const errors = new RecentErrors();
    for (let at = 1; at <= 3; at++) errors.add({ at, source: "hub", code: "1006" });
    expect(errors.list).toEqual([{ at: 3, source: "hub", code: "1006", count: 3 }]);
    for (let at = 4; at < 30; at++) errors.add({ at, source: "hub", code: String(at) });
    expect(errors.list).toHaveLength(MAX_ERRORS);
    expect(errors.list[0]).toMatchObject({ at: 29 });
  });
});

describe("the charts", () => {
  let dir: string;
  let store: HistoryStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "llm-hub-local-"));
    store = HistoryStore.open(join(dir, "history.db"));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (at: number, end: Partial<RequestEnd> = {}) => {
    store.addRequest(at, {
      model: "a:1b",
      outcome: "stop",
      promptTokens: 10,
      completionTokens: 20,
      firstTokenMs: 100,
      totalMs: 900,
      loadMs: 0,
      ...end,
    });
  };
  const NOON = Date.UTC(2026, 11, 27, 12);

  it("adds up tokens by step and model, and leaves out what is not in the range", () => {
    const from = NOON + HOUR - DAY;
    add(from - 1);
    add(from);
    add(from + HOUR - 1, { promptTokens: 5 });
    add(from + HOUR - 1, { model: "b:1b" });
    add(NOON + 60_000, { outcome: "cancelled", promptTokens: null, completionTokens: null });
    add(NOON + HOUR); // the clock was set back
    const charts = store.charts(NOON + 120_000, 1, 0);
    expect(charts).toMatchObject({ from, to: NOON + HOUR, stepMs: HOUR, gpuStepMs: 300_000 });
    expect(charts.tokens).toEqual([
      { at: from, model: "a:1b", requests: 2, promptTokens: 15, completionTokens: 40 },
      { at: from, model: "b:1b", requests: 1, promptTokens: 10, completionTokens: 20 },
      { at: NOON, model: "a:1b", requests: 1, promptTokens: 0, completionTokens: 0 },
    ]);
  });

  it("shows the typical and the slowest first token", () => {
    for (const firstTokenMs of [900, 100, 5_000, 200, null]) add(NOON, { firstTokenMs });
    add(NOON - 2 * HOUR, { firstTokenMs: 70 });
    add(NOON - 3 * HOUR, { firstTokenMs: null });
    expect(store.charts(NOON, 1, 0).firstToken).toEqual([
      { at: NOON - 2 * HOUR, typicalMs: 70, slowestMs: 70 },
      { at: NOON, typicalMs: 200, slowestMs: 5_000 },
    ]);
  });

  it.each([
    [0, Date.UTC(2026, 11, 27)],
    [330, Date.UTC(2026, 11, 26, 18, 30)],
    [-600, Date.UTC(2026, 11, 27, 10)],
  ])("begins a day at the viewer's midnight, %i minutes from UTC", (offset, midnight) => {
    add(midnight - 1);
    add(midnight);
    const charts = store.charts(NOON, 30, offset);
    expect(charts.to - charts.from).toBe(30 * DAY);
    expect(charts.to).toBe(midnight + DAY);
    expect(charts.tokens.map(({ at }) => at)).toEqual([midnight - DAY, midnight]);
  });

  it("shows the highest values of the card", () => {
    store.addReading(NOON - 90 * 60_000, { utilPct: 40, tempC: 50 });
    store.addReading(NOON - 70 * 60_000, { utilPct: 90, vramUsedMb: 1_000 });
    const [value, ...more] = store.charts(NOON, 7, 0).gpu;
    expect(more).toEqual([]);
    expect(value).toEqual({
      at: NOON - 2 * HOUR,
      utilPct: 90,
      vramUsedMb: 1_000,
      vramTotalMb: null,
      tempC: 50,
      powerW: null,
    });
    expect(store.charts(NOON, 1, 0).gpu).toHaveLength(2);
  });
});

describe("the connector", () => {
  let hub: FakeHub;
  let ollama: FakeOllama;
  let connector: RunningConnector | undefined;
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "llm-hub-local-"));
    hub = await startFakeHub();
    ollama = await startFakeOllama();
  });
  afterEach(async () => {
    connector?.shutdown("test-end");
    await connector?.done;
    connector = undefined;
    await hub.close();
    await ollama.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const start = async ({ localPort }: { localPort: number | undefined } = { localPort: 0 }) => {
    const { log, lines } = captureLogger();
    connector = startConnector(
      { ...testConfig(hub.url, ollama.url), localPort, historyFile: join(dir, "history.db") },
      {
        log,
        clientOptions: { timings: FAST, random: () => 0.5 },
        pageDir: PAGE_DIR,
        minReportGapMs: 0,
        runNvidiaSmi: () => Promise.resolve(NVIDIA_SMI_LINE),
      },
    );
    const port = await connector.local?.listening;
    return { connector, lines, port, url: `http://localhost:${String(port)}` };
  };

  it("opens no port unless it is told to", async () => {
    const { connector } = await start({ localPort: undefined });
    expect(connector.local).toBeUndefined();
  });

  it("shows what happens, without any text, token or address of the hub", async () => {
    ollama.ps = () => ({ body: { models: [{ name: "slow:1b", size_vram: 1_048_576_000 }] } });
    ollama.chat = async ({ body, response, aborted }) => {
      if ((body as { model: string }).model === "missing:1b") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "model ERROR-TEXT not found" }));
        return;
      }
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(`${JSON.stringify(contentLine("ANSWER-TEXT"))}\n`);
      await aborted;
    };
    const { url } = await start();
    const c = await hub.connections.next();
    await c.accept();
    const ask = (id: string, model: string) => {
      c.send({
        type: "inference.request",
        id,
        payload: {
          model,
          messages: [{ role: "user", content: "PROMPT-TEXT" }],
          options: { maxTokens: 16, numCtx: 4096 },
          keepAlive: "5m",
        },
      });
    };
    ask("0193b7f2-6c1e-7a3b-8c4d-000000000001", "missing:1b");
    await c.nextOf("inference.error");
    ask("0193b7f2-6c1e-7a3b-8c4d-000000000002", "slow:1b");
    await c.nextOf("inference.delta");
    const states = await watch(url, ({ gpu, loaded }) => gpu !== null && loaded !== null);
    const some = expect.any(Number) as number;
    expect(states.at(-1)).toEqual({
      at: some,
      hub: { state: "connected", since: some },
      gpu: {
        name: "NVIDIA GeForce GTX 1650",
        utilPct: 0,
        vramUsedMb: 0,
        vramTotalMb: 4096,
        tempC: 41.97,
        powerW: 11.93,
      },
      loaded: [{ name: "slow:1b", vramMb: 1000 }],
      running: [{ model: "slow:1b", startedAt: some, firstTokenAt: some, pieces: 1 }],
      errors: [
        { at: some, source: "request", code: "MODEL_NOT_FOUND", model: "missing:1b", count: 1 },
      ],
    });
    const history = await (await fetch(`${url}/history?days=1`)).text();
    expect(history).toContain("missing:1b");
    const all = JSON.stringify(states) + history;
    expect(all).not.toMatch(/-TEXT|0193b7f2/);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(new URL(hub.url).host);
  });

  it("works while the hub cannot be reached, and says why", async () => {
    hub.rejectStatus = 503;
    const { url } = await start();
    const states = await watch(url, ({ errors, gpu }) => errors.length > 0 && gpu !== null);
    expect(states.at(-1)).toMatchObject({
      hub: { state: "connecting" },
      gpu: { tempC: 41.97 },
      errors: [{ source: "hub", code: "503" }],
    });
    expect((await fetch(`${url}/history?days=30`)).status).toBe(200);
  });

  it("says since when the connection is lost, or taken over", async () => {
    const { url } = await start();
    const first = await hub.connections.next();
    await first.accept();
    await watch(url, (state) => state.hub.state === "connected");
    first.socket.close(1012);
    const second = await hub.connections.next();
    await second.accept();
    second.socket.close(4000);
    const states = await watch(url, (state) => state.hub.state === "replaced");
    expect(states.at(-1)?.errors.map(({ code }) => code)).toEqual(["4000", "1012"]);
  });

  it("closes with the connector, also when somebody watches", async () => {
    const { connector, url } = await start();
    const watching = watch(url, () => false);
    const ended = expect(watching).rejects.toThrow();
    await vi.waitFor(async () => {
      expect((await fetch(`${url}/history?days=1`)).status).toBe(200);
    });
    connector.shutdown("test");
    await connector.done;
    await ended;
    await expect(fetch(`${url}/history?days=1`)).rejects.toThrow();
  });

  it("goes on when the port is taken", async () => {
    const { port } = await serve();
    const { lines, port: opened } = await start({ localPort: port });
    expect(opened).toBeUndefined();
    expect(lines.join("")).toContain("could not open the port of the local page");
    const c = await hub.connections.next();
    await c.accept();
    await c.nextOf("node.metrics");
  });
});
