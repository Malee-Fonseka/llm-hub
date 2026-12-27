import {
  FRAME_MAX_BYTES,
  parseConnectorFrame,
  type ConnectorFrameInput,
  type HubFrameInput,
} from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR_VERSION, startConnector, type RunningConnector } from "../src/connector.js";
import {
  captureLogger,
  PAGE_DIR,
  contentLine,
  FAST,
  sleep,
  startFakeHub,
  startFakeOllama,
  testConfig,
  TOKEN,
  type FakeHub,
  type FakeOllama,
  NVIDIA_SMI_LINE,
  type TestFrame,
  tagEntry,
  writeLines,
} from "./helpers.js";

let hub: FakeHub;
let ollama: FakeOllama;
let running: RunningConnector | undefined;
let logLines: string[];

function start(
  options: {
    ollamaUrl?: string;
    stayDownReminderMs?: number;
    nvidiaSmi?: () => Promise<string>;
    pongTimeoutMs?: number;
    parallelRequests?: number;
  } = {},
): RunningConnector {
  const { log, lines } = captureLogger();
  logLines = lines;
  const config = {
    ...testConfig(hub.url, options.ollamaUrl ?? ollama.url),
    parallelRequests: options.parallelRequests ?? 1,
  };
  running = startConnector(config, {
    log,
    clientOptions: {
      timings: { ...FAST, pongTimeoutMs: options.pongTimeoutMs ?? FAST.pongTimeoutMs },
      random: () => 0.5,
    },
    pageDir: PAGE_DIR,
    minReportGapMs: 0,
    runNvidiaSmi: options.nvidiaSmi ?? (() => Promise.resolve(NVIDIA_SMI_LINE)),
    ...(options.stayDownReminderMs === undefined
      ? {}
      : { stayDownReminderMs: options.stayDownReminderMs }),
  });
  return running;
}

beforeEach(async () => {
  hub = await startFakeHub();
  ollama = await startFakeOllama();
});

afterEach(async () => {
  running?.shutdown("test-end");
  await running?.done;
  running = undefined;
  await hub.close();
  await ollama.close();
  // The token must never reach the logs, whatever the test did.
  expect(logLines.join("\n")).not.toContain(TOKEN);
});

describe("connecting", () => {
  it("sends the token and protocol headers, then hello as the first frame", async () => {
    start();
    const connection = await hub.connections.next();
    expect(connection.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(connection.headers["x-protocol-version"]).toBe("1");
    const result = parseConnectorFrame(await connection.messages.next());
    expect(result).toMatchObject({
      kind: "frame",
      frame: {
        type: "hello",
        payload: {
          nodeId: "test-pc",
          connectorVersion: CONNECTOR_VERSION,
          engine: { name: "ollama", version: "0.40.22" },
        },
      },
    });
  });

  it("says how many requests it can run at once, and warns when the hub allows fewer", async () => {
    const warnings = () => logLines.filter((line) => line.includes("PARALLEL_REQUESTS"));
    for (const parallelRequests of [1, 2]) {
      const connector = start({ parallelRequests });
      const connection = await hub.connections.next();
      const hello = await connection.accept(); // the hub allows one
      expect(hello).toMatchObject({ payload: { maxConcurrency: parallelRequests } });
      await connection.nextOf("node.metrics");
      expect(warnings()).toHaveLength(parallelRequests - 1);
      connector.shutdown("test");
      await connector.done;
    }
  });

  it("reports engine version unknown when Ollama is down", async () => {
    await ollama.close();
    start({ ollamaUrl: "http://127.0.0.1:9" });
    const connection = await hub.connections.next();
    expect(await connection.accept()).toMatchObject({
      payload: { engine: { name: "ollama", version: "unknown" } },
    });
    ollama = await startFakeOllama(); // for afterEach
  });

  it("can send frames only after hello.ack", async () => {
    const connector = start();
    const connection = await hub.connections.next();
    const frame: ConnectorFrameInput = {
      type: "node.metrics",
      payload: { loaded: [{ name: "marker:1b", vramMb: 7 }] },
    };
    await vi.waitFor(() => {
      expect(connection.messages.size).toBe(1); // hello
    });
    expect(connector.client.send(frame)).toBe(false);
    await connection.accept();
    await vi.waitFor(() => {
      expect(connector.client.isReady).toBe(true);
    });
    expect(connector.client.send(frame)).toBe(true);
    let seen: TestFrame;
    do {
      seen = await connection.nextOf("node.metrics"); // the reporter sends metrics too
    } while (JSON.stringify(seen.payload) !== JSON.stringify(frame.payload));
  });
});

describe("reconnecting", () => {
  it("reconnects after the hub closes the socket, and sends hello again", async () => {
    start();
    const first = await hub.connections.next();
    await first.accept();
    first.socket.close(1000, "normal");
    const second = await hub.connections.next();
    expect(JSON.parse(await second.messages.next())).toMatchObject({ type: "hello" });
  });

  it("reconnects when no hello.ack arrives", async () => {
    start();
    const first = await hub.connections.next();
    await first.messages.next(); // hello, never acknowledged
    expect((await first.closed).code).toBe(1000);
    await hub.connections.next();
  });

  it("retries while the upgrade gets HTTP 404 (route not deployed yet)", async () => {
    hub.rejectStatus = 404;
    start();
    await vi.waitFor(() => {
      expect(hub.attempts.length).toBeGreaterThanOrEqual(3);
    });
    hub.rejectStatus = undefined;
    await hub.connections.next();
  });

  it("reconnects when pongs stop", async () => {
    hub.autoPong = false;
    start();
    const first = await hub.connections.next();
    await first.accept();
    await vi.waitFor(() => {
      expect(first.pings).toBeGreaterThan(0);
    });
    // The connector gives up on the socket once no pong came for pongTimeoutMs.
    expect((await first.closed).code).toBe(1006);
    expect(logLines.join("")).toContain("no pong from hub");
    hub.autoPong = true;
    await hub.connections.next();
  });

  it("stays connected while pongs arrive", async () => {
    const connector = start();
    const connection = await hub.connections.next();
    await connection.accept();
    await sleep(FAST.pongTimeoutMs * 2);
    expect(connection.pings).toBeGreaterThanOrEqual(3);
    expect(connector.client.isReady).toBe(true);
    expect(hub.connections.size).toBe(0);
  });
});

describe("close codes", () => {
  it.each([4401, 4426])("exits with code 1 on %i", async (code) => {
    const connector = start();
    const connection = await hub.connections.next();
    await connection.accept();
    connection.socket.close(code);
    expect(await connector.done).toBe(1);
    expect(logLines.join("")).toContain("hub refused the connector");
  });

  it.each([401, 403])("exits with code 1 when the upgrade gets HTTP %i", async (status) => {
    hub.rejectStatus = status;
    const connector = start();
    expect(await connector.done).toBe(1);
    expect(hub.attempts).toHaveLength(1);
  });

  it("stays down on 4000 without reconnecting, and exits 0 on shutdown", async () => {
    const connector = start({ stayDownReminderMs: 30 });
    const connection = await hub.connections.next();
    await connection.accept();
    connection.socket.close(4000, "replaced");
    await vi.waitFor(() => {
      expect(logLines.join("")).toContain("still replaced by another connector");
    });
    expect(hub.attempts).toHaveLength(1);
    let finished = false;
    void connector.done.then(() => {
      finished = true;
    });
    await sleep(50);
    expect(finished).toBe(false);
    connector.shutdown("SIGTERM");
    expect(await connector.done).toBe(0);
  });
});

describe("bad hub frames", () => {
  it("closes with 4400 on an invalid frame, then reconnects", async () => {
    start();
    const first = await hub.connections.next();
    await first.accept();
    first.socket.send(JSON.stringify({ v: 1, type: "inference.cancel", ts: 1, payload: {} }));
    expect((await first.closed).code).toBe(4400);
    await hub.connections.next();
    const log = logLines.join("");
    expect(log).toContain("invalid hub frame");
    expect(log).toContain('"path":"id"');
  });

  it("closes with 4400 on a binary frame", async () => {
    start();
    const first = await hub.connections.next();
    await first.accept();
    first.socket.send(Buffer.from("{}"), { binary: true });
    expect((await first.closed).code).toBe(4400);
  });

  it("ignores unknown frame types", async () => {
    const connector = start();
    const connection = await hub.connections.next();
    await connection.accept();
    connection.socket.send(JSON.stringify({ v: 1, type: "node.future", ts: 1, payload: {} }));
    await vi.waitFor(() => {
      expect(logLines.join("")).toContain("unknown hub frame type");
    });
    expect(connector.client.isReady).toBe(true);
  });

  it.each(["shell.exec", "__proto__", "constructor", "toString"])(
    "does nothing for the command %s",
    async (type) => {
      const connector = start();
      const connection = await hub.connections.next();
      await connection.accept();
      const id = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
      const payload = { name: "new:1b", command: "whoami" };
      connection.socket.send(JSON.stringify({ v: 1, type, id, ts: 1, payload }));
      await vi.waitFor(() => {
        expect(logLines.join("")).toContain("unknown hub frame type");
      });
      expect(connector.client.isReady).toBe(true);
      expect([ollama.chatBodies, ollama.pullBodies, ollama.generateBodies]).toEqual([[], [], []]);
    },
  );

  it("closes with 4413 on a frame over 1 MiB", async () => {
    start();
    const first = await hub.connections.next();
    await first.accept();
    first.socket.send("x".repeat(FRAME_MAX_BYTES + 1));
    expect((await first.closed).code).toBe(4413);
  });

  it("refuses to send an oversize frame", async () => {
    const connector = start();
    const connection = await hub.connections.next();
    await connection.accept();
    await vi.waitFor(() => {
      expect(connector.client.isReady).toBe(true);
    });
    const sent = connector.client.send({
      type: "inference.delta",
      id: "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d",
      payload: { content: "x".repeat(FRAME_MAX_BYTES) },
    });
    expect(sent).toBe(false);
    expect(logLines.join("")).toContain("refused to send an invalid frame");
  });
});

describe("inference", () => {
  const ID = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
  const request: HubFrameInput = {
    type: "inference.request",
    id: ID,
    payload: {
      model: "qwen3:1.7b",
      messages: [{ role: "user", content: "PROMPT-TEXT" }],
      options: { maxTokens: 16, numCtx: 4096 },
      keepAlive: "5m",
    },
  };

  it("answers inference.request with deltas and one done through the hub socket", async () => {
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    connection.send(request);
    const frames: TestFrame[] = [];
    while (!frames.some((f) => f.type === "inference.done")) {
      frames.push(await connection.nextOf("inference.delta", "inference.done"));
    }
    expect(frames.map((f) => f.type)).toEqual(["inference.delta", "inference.done"]);
    expect(frames[0]?.payload).toEqual({ content: "Hello" });
    expect(frames[1]?.payload).toMatchObject({
      finishReason: "stop",
      usage: { completionTokens: 3 },
    });
    expect(logLines.join("")).not.toContain("PROMPT-TEXT");
  });

  it("passes only the known fields on to Ollama", async () => {
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    const payload = {
      ...request.payload,
      url: "http://192.0.2.1/",
      tools: [{}],
      options: { maxTokens: 16, numCtx: 4096, num_gpu: 0, main_gpu: 7 },
    };
    connection.socket.send(JSON.stringify({ v: 1, ts: 1, type: request.type, id: ID, payload }));
    await connection.nextOf("inference.done");
    const sent = JSON.stringify(ollama.chatBodies);
    expect(ollama.chatBodies).toHaveLength(1);
    expect(sent).not.toMatch(/192\.0\.2\.1|tools|num_gpu|main_gpu/);
  });

  it("cancel stops the Ollama request and answers with a cancelled done", async () => {
    let aborted: Promise<void> | undefined;
    ollama.chat = async (call) => {
      aborted = call.aborted;
      await writeLines(
        call.response,
        Array.from({ length: 500 }, () => contentLine("x")),
        10,
      );
    };
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    connection.send(request);
    expect(await connection.nextOf("inference.delta")).toMatchObject({ type: "inference.delta" });
    connection.send({
      type: "inference.cancel",
      id: ID,
      payload: { reason: "client_disconnected" },
    });
    let last: TestFrame;
    do {
      last = await connection.nextOf("inference.delta", "inference.done");
    } while (last.type === "inference.delta");
    expect(last).toMatchObject({ type: "inference.done", payload: { finishReason: "cancelled" } });
    await expect(aborted).resolves.toBeUndefined();
  });

  it("aborts the Ollama request when the hub disconnects", async () => {
    let aborted: Promise<void> | undefined;
    ollama.chat = async (call) => {
      aborted = call.aborted;
      await writeLines(
        call.response,
        Array.from({ length: 500 }, () => contentLine("x")),
        10,
      );
    };
    const connector = start();
    const connection = await hub.connections.next();
    await connection.accept();
    connection.send(request);
    await connection.nextOf("inference.delta");
    connection.socket.terminate();
    await expect(aborted).resolves.toBeUndefined();
    expect(connector.runner.activeCount).toBe(0);
  });
});

describe("node reporting", () => {
  it("puts the GPU in hello", async () => {
    start();
    const connection = await hub.connections.next();
    expect(await connection.accept()).toMatchObject({
      payload: { gpu: { name: "NVIDIA GeForce GTX 1650", vramTotalMb: 4096 } },
    });
  });

  it("sends the inventory and metrics after hello.ack, then metrics every interval", async () => {
    ollama.ps = () => ({
      body: { models: [{ name: "qwen3:1.7b", size_vram: 1_706_788_125 }] },
    });
    start();
    const connection = await hub.connections.next();
    await connection.accept(40);
    expect(await connection.nextOf("node.inventory")).toMatchObject({
      payload: { models: [{ name: "qwen3:1.7b", contextLength: 40_960, family: "qwen3" }] },
    });
    expect((await connection.nextOf("node.metrics")).payload).toEqual({
      gpu: { utilPct: 0, vramUsedMb: 0, vramTotalMb: 4096, tempC: 41.97, powerW: 11.93 },
      loaded: [{ name: "qwen3:1.7b", vramMb: 1628 }],
    });
    await connection.nextOf("node.metrics");
    await connection.nextOf("node.metrics");
  });

  it("answers node.refresh with both", async () => {
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    await connection.nextOf("node.inventory");
    await connection.nextOf("node.metrics");
    ollama.tags = () => ({ body: { models: [] } });
    connection.send({ type: "node.refresh", payload: {} });
    expect(await connection.nextOf("node.inventory")).toMatchObject({ payload: { models: [] } });
    await connection.nextOf("node.metrics");
  });

  it("unloads all models when the hub asks, then reports at once", async () => {
    let models = [{ name: "qwen3:1.7b", size_vram: 1_706_788_125 }];
    ollama.ps = () => ({ body: { models } });
    ollama.generate = () => {
      models = [];
      return { body: { done: true } };
    };
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    expect((await connection.nextOf("node.metrics")).payload.loaded).toHaveLength(1);
    const id = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
    connection.send({ type: "model.unload_all", id, payload: {} });
    expect(await connection.nextOf("op.result")).toMatchObject({ id, payload: { ok: true } });
    expect((await connection.nextOf("node.metrics")).payload.loaded).toEqual([]);
  });

  it("downloads a model, lists it, then says it is done", async () => {
    ollama.pull = ({ response }) => {
      ollama.tags = () => ({ body: { models: [tagEntry("new:1b")] } });
      return writeLines(response, [{ status: "pulling manifest" }, { status: "success" }]);
    };
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    await connection.nextOf("node.inventory");
    const id = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
    connection.send({ type: "model.pull", id, payload: { name: "new:1b" } });
    const types = ["op.progress", "node.inventory", "op.result"];
    expect(await connection.nextOf(...types)).toMatchObject({ id, type: "op.progress" });
    expect(await connection.nextOf(...types)).toMatchObject({
      payload: { models: [{ name: "new:1b" }] },
    });
    expect(await connection.nextOf(...types)).toMatchObject({ id, payload: { ok: true } });
  });

  it("pauses during a download, which goes on until it is cancelled", async () => {
    const stopped = new Promise<void>((resolve) => {
      ollama.pull = async ({ response, aborted }) => {
        response.writeHead(200);
        response.write('{"status":"pulling manifest"}\n');
        await aborted;
        resolve();
      };
    });
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    const [pull, pause] = [
      "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d",
      "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6e",
    ] as const;
    connection.send({ type: "model.pull", id: pull, payload: { name: "big:70b" } });
    await connection.nextOf("op.progress");
    connection.send({ type: "model.unload_all", id: pause, payload: {} });
    expect(await connection.nextOf("op.result")).toMatchObject({
      id: pause,
      payload: { ok: true },
    });
    connection.send({ type: "op.cancel", id: pull, payload: {} });
    expect(await connection.nextOf("op.result")).toMatchObject({
      id: pull,
      payload: { ok: false, code: "CANCELLED" },
    });
    await stopped;
  });

  it("stops a download when the connection is lost", async () => {
    const stopped = new Promise<void>((resolve) => {
      ollama.pull = async ({ response, aborted }) => {
        response.writeHead(200);
        response.write('{"status":"pulling manifest"}\n');
        await aborted;
        resolve();
      };
    });
    start();
    const connection = await hub.connections.next();
    await connection.accept();
    const id = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
    connection.send({ type: "model.pull", id, payload: { name: "big:70b" } });
    await connection.nextOf("op.progress");
    connection.socket.terminate();
    await stopped;
    const next = await hub.connections.next();
    await next.accept();
    await next.nextOf("node.metrics");
    next.send({
      type: "model.unload",
      id: "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6e",
      payload: { name: "x" },
    });
    // The first answer on the new connection is not about the stopped download.
    expect(await next.nextOf("op.result")).toMatchObject({
      id: "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6e",
      payload: { ok: true },
    });
  });

  it("works without nvidia-smi: no gpu anywhere, one warning", async () => {
    const missing = Object.assign(new Error("spawn nvidia-smi ENOENT"), { code: "ENOENT" });
    start({ nvidiaSmi: () => Promise.reject(missing) });
    const connection = await hub.connections.next();
    const hello = (await connection.accept(30)) as TestFrame;
    expect(hello.payload).not.toHaveProperty("gpu");
    for (let i = 0; i < 3; i++) {
      expect((await connection.nextOf("node.metrics")).payload).toEqual({ loaded: [] });
    }
    const warned = logLines.filter((l) => l.includes('"level":40') && l.includes("nvidia-smi"));
    expect(warned).toHaveLength(1);
  });

  it("sends the inventory once Ollama comes up after the connect", async () => {
    await ollama.close();
    const late = await startFakeOllama();
    const port = new URL(late.url).port;
    await late.close();
    start({ ollamaUrl: `http://127.0.0.1:${port}` });
    const connection = await hub.connections.next();
    await connection.accept(30);
    await connection.nextOf("node.metrics");
    ollama = await startFakeOllama(undefined, Number(port));
    expect(await connection.nextOf("node.inventory")).toMatchObject({
      payload: { models: [{ name: "qwen3:1.7b" }] },
    });
  });
});

describe("shutdown", () => {
  it("runs disconnect hooks, closes with 1000 and finishes with exit code 0", async () => {
    const connector = start();
    const hook = vi.fn();
    connector.dispatcher.onDisconnect(hook);
    const connection = await hub.connections.next();
    await connection.accept();
    connector.shutdown("SIGTERM");
    expect(await connection.closed).toEqual({ code: 1000, reason: "shutdown" });
    expect(await connector.done).toBe(0);
    expect(hook).toHaveBeenCalled();
    expect(hub.attempts).toHaveLength(1);
  });

  it("stops within a moment when the hub never confirms the close", async () => {
    // The heartbeat must not be what ends the connection here.
    const connector = start({ pongTimeoutMs: 60_000 });
    const hook = vi.fn();
    connector.dispatcher.onDisconnect(hook);
    const connection = await hub.connections.next();
    await connection.accept();
    await connection.nextOf("node.metrics");
    connection.socket.pause(); // reads nothing any more, so it cannot answer the close either
    const startedAt = Date.now();
    connector.shutdown("SIGTERM");
    expect(await connector.done).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(hook).toHaveBeenCalled();
    expect(hub.attempts).toHaveLength(1);
  });

  it("stops while waiting to reconnect", async () => {
    hub.rejectStatus = 503;
    const connector = start();
    await vi.waitFor(() => {
      expect(hub.attempts.length).toBeGreaterThanOrEqual(1);
    });
    connector.shutdown("SIGINT");
    expect(await connector.done).toBe(0);
  });
});
