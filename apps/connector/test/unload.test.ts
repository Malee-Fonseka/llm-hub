import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError } from "../src/engine/adapter.js";
import { unloadModels } from "../src/engine/ollama/unload.js";
import { MAX_UNLOADS, unloadAllHandler } from "../src/ops/unload-all.js";
import { captureLogger, startFakeOllama, type FakeOllama } from "./helpers.js";

const OP = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
const PATIENT = { timeoutMs: 5_000, pollMs: 5 };
/** For models that never leave. */
const SHORT = { timeoutMs: 100, pollMs: 5 };

let ollama: FakeOllama;

beforeEach(async () => {
  ollama = await startFakeOllama();
});
afterEach(() => ollama.close());

/** Ollama with these models in memory; an unloaded one is still listed for `linger` more calls. */
function load(names: string[], { linger = 0, stuck = [] as string[] } = {}): void {
  const memory = new Map(names.map((name) => [name, Infinity]));
  ollama.ps = () => {
    const models = [...memory.keys()].map((name) => ({ name, size_vram: 1 }));
    for (const [name, left] of memory) {
      if (left <= 0) memory.delete(name);
      else memory.set(name, left - 1);
    }
    return { body: { models } };
  };
  ollama.generate = ({ model }) => {
    if (stuck.includes(model)) return { status: 500, body: { error: "cannot unload" } };
    if (linger === 0) memory.delete(model);
    else memory.set(model, linger);
    return { body: { model, response: "", done: true, done_reason: "unload" } };
  };
}

const unload = (timings = PATIENT) => unloadModels(ollama.url, timings);

describe("unloadModels", () => {
  it("does nothing when no model is in memory", async () => {
    expect(await unload()).toBe(0);
    expect(ollama.generateBodies).toEqual([]);
  });

  it("unloads each model with keep_alive 0 and no prompt", async () => {
    load(["qwen3:1.7b", "hf.co/user/odd name:Q4"]);
    expect(await unload()).toBe(2);
    expect(ollama.generateBodies).toEqual([
      { model: "qwen3:1.7b", prompt: "", keep_alive: 0, stream: false },
      { model: "hf.co/user/odd name:Q4", prompt: "", keep_alive: 0, stream: false },
    ]);
  });

  it("waits until the memory is free, asking once per model", async () => {
    load(["qwen3:1.7b"], { linger: 3 });
    expect(await unload()).toBe(1);
    expect(ollama.generateBodies).toHaveLength(1);
    expect(ollama.ps().body).toEqual({ models: [] });
  });

  it("fails when a model stays, after unloading the others", async () => {
    load(["stuck:1b", "gemma3:1b"], { stuck: ["stuck:1b"] });
    await expect(unload(SHORT)).rejects.toThrow("HTTP 500");
    expect(ollama.ps().body).toEqual({ models: [{ name: "stuck:1b", size_vram: 1 }] });

    load(["slow:1b"], { linger: 1_000_000 });
    await expect(unload(SHORT)).rejects.toMatchObject({ code: "OP_FAILED", retryable: true });
  });

  it("fails when Ollama does not answer", async () => {
    ollama.ps = () => ({ status: 503, body: {} });
    await expect(unload()).rejects.toBeInstanceOf(EngineError);
  });
});

describe("model.unload_all", () => {
  async function handle(run: () => Promise<number>) {
    const calls: unknown[] = [];
    const { log, lines } = captureLogger();
    const handler = unloadAllHandler({
      engine: { unloadAll: run },
      cancelLoads: () => {
        calls.push("cancelLoads");
        return Promise.resolve();
      },
      send: (frame) => {
        calls.push(frame);
        return true;
      },
      refresh: () => calls.push("refresh"),
      log,
    });
    await handler({ type: "model.unload_all", id: OP, ts: 1, payload: {} });
    return { calls, lines };
  }

  it("answers with one result, then reports the freed memory", async () => {
    const { calls } = await handle(() => Promise.resolve(2));
    expect(calls).toEqual([
      "cancelLoads",
      { type: "op.result", id: OP, payload: { ok: true } },
      "refresh",
    ]);
  });

  it("refuses more than some at once, and takes new ones when they are done", async () => {
    const ends: (() => void)[] = [];
    const codes: unknown[] = [];
    const handler = unloadAllHandler({
      engine: {
        unloadAll: () =>
          new Promise((resolve) => {
            ends.push(() => {
              resolve(0);
            });
          }),
      },
      cancelLoads: () => Promise.resolve(),
      send: ({ payload }) => {
        codes.push("ok" in payload && !payload.ok ? payload.code : "ok");
        return true;
      },
      refresh: () => undefined,
      log: captureLogger().log,
    });
    const ask = async () => {
      await handler({ type: "model.unload_all", id: OP, ts: 1, payload: {} });
    };
    const all = Array.from({ length: MAX_UNLOADS }, ask);
    await ask();
    expect(codes).toEqual(["QUEUE_FULL"]);
    for (const end of ends) end();
    await Promise.all(all);
    const next = ask();
    await vi.waitFor(() => {
      expect(ends).toHaveLength(MAX_UNLOADS + 1);
    });
    ends.at(-1)?.();
    await next;
    expect(codes.slice(1)).toEqual(Array(MAX_UNLOADS + 1).fill("ok"));
  });

  it("answers OP_FAILED on an engine failure, and hides unexpected ones", async () => {
    const failed = (message: string) => [
      "cancelLoads",
      { type: "op.result", id: OP, payload: { ok: false, code: "OP_FAILED", message } },
      "refresh",
    ];
    const engine = await handle(() =>
      Promise.reject(new EngineError("ENGINE_ERROR", "engine unreachable", true)),
    );
    expect(engine.calls).toEqual(failed("engine unreachable"));
    const bug = await handle(() => Promise.reject(new TypeError("x is undefined")));
    expect(bug.calls).toEqual(failed("connector error"));
    expect(bug.lines.join()).toContain("x is undefined");
  });
});
