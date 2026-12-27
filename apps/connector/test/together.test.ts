import type { HubFrameInput } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startConnector, type RunningConnector } from "../src/connector.js";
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
  type FakeHub,
  type FakeOllama,
  type HubConnection,
} from "./helpers.js";

// Things that reach the connector while it is busy with something else (ARCHITECTURE §3).

const MODEL = "qwen3:1.7b";
const [A, B, OP] = [
  "0193b7f2-6c1e-7a3b-8c4d-00000000000a",
  "0193b7f2-6c1e-7a3b-8c4d-00000000000b",
  "0193b7f2-6c1e-7a3b-8c4d-00000000000c",
] as const;

let hub: FakeHub;
let ollama: FakeOllama;
let connector: RunningConnector;
let connection: HubConnection;

beforeEach(async () => {
  hub = await startFakeHub();
  ollama = await startFakeOllama();
  connector = startConnector(testConfig(hub.url, ollama.url), {
    log: captureLogger().log,
    clientOptions: { timings: { ...FAST, pongTimeoutMs: 2_000 }, random: () => 0.5 },
    pageDir: PAGE_DIR,
    minReportGapMs: 0,
    runNvidiaSmi: () => Promise.resolve(NVIDIA_SMI_LINE),
  });
  connection = await hub.connections.next();
  await connection.accept();
});
afterEach(async () => {
  connector.shutdown("test");
  await connector.done;
  await hub.close();
  await ollama.close();
});

const request = (id: string): HubFrameInput => ({
  type: "inference.request",
  id,
  payload: {
    model: MODEL,
    messages: [{ role: "user", content: "PROMPT-TEXT" }],
    options: { maxTokens: 16, numCtx: 4096 },
    keepAlive: "5m",
  },
});

/**
 * Ollama as it behaves with a model in use: each answer waits after its first word until `finish`, and
 * the model leaves the memory only when it was asked to and nothing uses it.
 */
function busyOllama() {
  const answers: (() => void)[] = [];
  const aborted: Promise<void>[] = [];
  let [inUse, loaded, leaving] = [0, true, false];
  const settle = () => {
    if (leaving && inUse === 0) [loaded, leaving] = [false, false];
  };
  ollama.chat = async ({ response, aborted: gone }) => {
    aborted.push(gone);
    inUse += 1;
    loaded = true;
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.write(`${JSON.stringify(contentLine("first "))}\n`);
    await Promise.race([gone, new Promise<void>((resolve) => answers.push(resolve))]);
    inUse -= 1;
    response.end(`${JSON.stringify(contentLine("last"))}\n${JSON.stringify(finalLine())}\n`);
    settle();
  };
  ollama.ps = () => ({ body: { models: loaded ? [{ name: MODEL, size_vram: 1 }] : [] } });
  ollama.generate = () => {
    leaving = true;
    settle();
    return { body: { done: true } };
  };
  return {
    aborted,
    finish: () => {
      for (const end of answers.splice(0)) end();
    },
  };
}

const answer = async (id: string) => {
  let text = "";
  for (;;) {
    const f = await connection.nextOf("inference.delta", "inference.done", "inference.error");
    expect(f.id).toBe(id);
    if (f.type !== "inference.delta") return { type: f.type, text, payload: f.payload };
    text += String(f.payload.content);
  }
};

describe("while a model answers", () => {
  it.each(["model.delete", "model.unload"] as const)(
    "%s waits for the end of the answer",
    async (type) => {
      const model = busyOllama();
      const removed = vi.fn(() => ({ body: "" }));
      ollama.remove = removed;
      connection.send(request(A));
      await connection.nextOf("inference.delta");
      connection.send({ type, id: OP, payload: { name: MODEL } });
      await vi.waitFor(() => {
        expect(ollama.generateBodies).toHaveLength(1);
      });
      expect(removed).not.toHaveBeenCalled();
      model.finish();
      expect(await answer(A)).toMatchObject({ type: "inference.done", text: "last" });
      expect(await connection.nextOf("op.result")).toMatchObject({ id: OP, payload: { ok: true } });
      expect(removed).toHaveBeenCalledTimes(type === "model.delete" ? 1 : 0);
    },
  );

  it("a second answer runs next to it, and cancelling one leaves the other", async () => {
    const model = busyOllama();
    connection.send(request(A));
    connection.send(request(B));
    const first = [
      await connection.nextOf("inference.delta"),
      await connection.nextOf("inference.delta"),
    ];
    expect(first.map((f) => f.id).sort()).toEqual([A, B]);
    connection.send({ type: "inference.cancel", id: A, payload: { reason: "timeout" } });
    expect(await answer(A)).toMatchObject({ payload: { finishReason: "cancelled" } });
    await Promise.any(model.aborted);
    model.finish();
    expect(await answer(B)).toMatchObject({ text: "last", payload: { finishReason: "stop" } });
  });
});

it("a request that comes during the unload of a pause is answered", async () => {
  const model = busyOllama();
  connection.send({ type: "model.unload_all", id: OP, payload: {} });
  connection.send(request(A)); // the owner has resumed at once
  await connection.nextOf("inference.delta");
  model.finish();
  expect(await answer(A)).toMatchObject({ type: "inference.done", text: "last" });
  expect(await connection.nextOf("op.result")).toMatchObject({ id: OP });
});

it("a cancel that comes with the last token gives one end", async () => {
  for (const cancelFirst of [true, false]) {
    const model = busyOllama();
    connection.send(request(A));
    await connection.nextOf("inference.delta");
    const cancel = () => {
      connection.send({
        type: "inference.cancel",
        id: A,
        payload: { reason: "client_disconnected" },
      });
    };
    if (cancelFirst) cancel();
    model.finish();
    if (!cancelFirst) cancel();
    expect((await answer(A)).type).toBe("inference.done");
    // The next end belongs to the next request.
    connection.send(request(B));
    await connection.nextOf("inference.delta");
    model.finish();
    expect(await answer(B)).toMatchObject({ payload: { finishReason: "stop" } });
  }
});

it("a lost connection ends an answer and a download, and the next one starts clean", async () => {
  const model = busyOllama();
  const stopped = new Promise<void>((resolve) => {
    ollama.pull = async ({ response, aborted }) => {
      response.writeHead(200);
      response.write('{"status":"pulling manifest"}\n');
      await aborted;
      resolve();
    };
  });
  connection.send({ type: "model.pull", id: OP, payload: { name: "big:70b" } });
  connection.send(request(A));
  await connection.nextOf("op.progress");
  await connection.nextOf("inference.delta");
  connection.socket.terminate();
  await Promise.all([stopped, model.aborted[0]]);

  connection = await hub.connections.next();
  await connection.accept();
  connection.send(request(B));
  await connection.nextOf("inference.delta");
  model.finish();
  expect(await answer(B)).toMatchObject({ type: "inference.done" });
  connection.send({ type: "model.unload", id: B, payload: { name: "other:1b" } });
  expect(await connection.nextOf("op.result", "op.progress")).toMatchObject({
    type: "op.result",
    id: B,
  });
});
