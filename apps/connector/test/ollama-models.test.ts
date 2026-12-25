import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PullProgress } from "../src/engine/adapter.js";
import { deleteModel, loadModel, pullModel } from "../src/engine/ollama/models.js";
import { unloadModels } from "../src/engine/ollama/unload.js";
import { sleep, startFakeOllama, writeLines, type FakeOllama } from "./helpers.js";

const NAME = "qwen3:1.7b";
const MANIFEST = { status: "pulling manifest" };
const layer = (digest: string, total: number, completed?: number) => ({
  status: `pulling ${digest}`,
  digest: `sha256:${digest}`,
  total,
  ...(completed === undefined ? {} : { completed }), // Ollama leaves a 0 out
});

let ollama: FakeOllama;

beforeEach(async () => {
  ollama = await startFakeOllama();
});
afterEach(() => ollama.close());

const open = () => new AbortController().signal;

describe("pullModel", () => {
  async function pull(lines: unknown[], silenceMs = 5_000) {
    ollama.pull = ({ response }) => writeLines(response, lines);
    const progress: PullProgress[] = [];
    await pullModel(ollama.url, NAME, open(), (p) => progress.push(p), silenceMs);
    return progress;
  }

  it("adds up the files of a model, so progress never starts again", async () => {
    const progress = await pull([
      MANIFEST,
      layer("aaa", 1000),
      layer("aaa", 1000, 600),
      layer("aaa", 1000, 1000),
      layer("bbb", 50, 10),
      layer("bbb", 50, 50),
      { status: "verifying sha256 digest" },
      { status: "success" },
    ]);
    expect(progress).toEqual([
      { status: "pulling manifest" },
      { status: "pulling aaa", completed: 0, total: 1000 },
      { status: "pulling aaa", completed: 600, total: 1000 },
      { status: "pulling aaa", completed: 1000, total: 1000 },
      { status: "pulling bbb", completed: 1010, total: 1050 },
      { status: "pulling bbb", completed: 1050, total: 1050 },
      { status: "verifying sha256 digest", completed: 1050, total: 1050 },
    ]);
    expect(ollama.pullBodies).toEqual([{ model: NAME, stream: true }]);
  });

  it("fails on an error in the middle of the stream", async () => {
    await expect(pull([MANIFEST, { error: "no space left on device" }])).rejects.toMatchObject({
      code: "ENGINE_ERROR",
      message: "no space left on device",
    });

    await expect(
      pull([MANIFEST, { error: "pull model manifest: file does not exist" }]),
    ).rejects.toMatchObject({
      code: "MODEL_NOT_FOUND",
      message: "pull model manifest: file does not exist",
    });
  });

  it("fails when the stream ends early, is cut off, or is not understood", async () => {
    await expect(pull([MANIFEST])).rejects.toThrow("ended without a result");
    await expect(pull(["not json"])).rejects.toThrow("not JSON");
    await expect(pull([{ foo: 1 }])).rejects.toThrow("unexpected shape");

    ollama.pull = ({ response }) => {
      response.writeHead(200);
      response.write(`${JSON.stringify(MANIFEST)}\n`, () => response.destroy());
    };
    await expect(pullModel(ollama.url, NAME, open(), () => undefined)).rejects.toMatchObject({
      code: "ENGINE_ERROR",
      message: "the connection to the engine was lost",
      retryable: true,
    });
  });

  it("stops the download at Ollama when cancelled", async () => {
    const stopped = new Promise<void>((resolve) => {
      ollama.pull = async ({ response, aborted }) => {
        response.writeHead(200);
        response.write(`${JSON.stringify(MANIFEST)}\n`);
        await aborted;
        resolve();
      };
    });
    const controller = new AbortController();
    const reason = new Error("stop");
    const pulling = pullModel(ollama.url, NAME, controller.signal, () => {
      controller.abort(reason);
    });
    await expect(pulling).rejects.toBe(reason);
    await stopped;
  });

  it("gives up on a silent engine, but not on a slow one", async () => {
    ollama.pull = ({ response }) =>
      writeLines(response, [MANIFEST, MANIFEST, MANIFEST, MANIFEST, { status: "success" }], 100);
    await pullModel(ollama.url, NAME, open(), () => undefined, 300); // 400 ms in all

    ollama.pull = ({ response }) => {
      response.writeHead(200);
      response.write(`${JSON.stringify(MANIFEST)}\n`);
    };
    await expect(pullModel(ollama.url, NAME, open(), () => undefined, 100)).rejects.toMatchObject({
      code: "OP_FAILED",
      message: "the engine did not answer in time",
    });
  });
});

describe("deleteModel", () => {
  it("frees the memory first, then deletes", async () => {
    const events: string[] = [];
    let loaded = [{ name: NAME }, { name: "gemma3:1b" }];
    ollama.ps = () => ({ body: { models: loaded } });
    ollama.generate = ({ model }) => {
      events.push(`unload ${model}`);
      loaded = loaded.filter(({ name }) => name !== model);
      return { body: { done: true } };
    };
    ollama.remove = ({ model }) => {
      events.push(`delete ${model}`);
      return { body: "" };
    };
    await deleteModel(ollama.url, NAME, open());
    expect(events).toEqual([`unload ${NAME}`, `delete ${NAME}`]);
  });

  it("says when the model does not exist", async () => {
    ollama.remove = () => ({ status: 404, body: { error: "model 'x' not found" } });
    await expect(deleteModel(ollama.url, "x", open())).rejects.toMatchObject({
      code: "MODEL_NOT_FOUND",
      message: "model 'x' not found",
    });
  });
});

describe("unloadModels with one name", () => {
  it("leaves the others, and knows a name without its tag", async () => {
    let loaded = [{ name: "Qwen3:latest" }, { name: "qwen3:1.7b" }, { name: "hf.co/a/b:Q4" }];
    ollama.ps = () => ({ body: { models: loaded } });
    ollama.generate = ({ model }) => {
      loaded = loaded.filter(({ name }) => name !== model);
      return { body: { done: true } };
    };
    expect(await unloadModels(ollama.url, { only: "qwen3", pollMs: 5 })).toBe(1);
    expect(loaded.map((m) => m.name)).toEqual(["qwen3:1.7b", "hf.co/a/b:Q4"]);
    expect(await unloadModels(ollama.url, { only: "not-loaded" })).toBe(0);
  });

  it("stops waiting when cancelled", async () => {
    ollama.ps = () => ({ body: { models: [{ name: NAME }] } });
    const controller = new AbortController();
    const reason = new Error("stop");
    ollama.generate = () => {
      controller.abort(reason);
      return { body: { done: true } };
    };
    await expect(
      unloadModels(ollama.url, { only: NAME, signal: controller.signal, pollMs: 5 }),
    ).rejects.toBe(reason);
  });
});

describe("loadModel", () => {
  it("loads without a prompt, with the context length of later requests", async () => {
    ollama.generate = () => ({ body: { done: true, done_reason: "load" } });
    await loadModel(ollama.url, { name: NAME, keepAlive: "-1", numCtx: 8192 }, open());
    await loadModel(ollama.url, { name: NAME, keepAlive: "5m" }, open());
    expect(ollama.generateBodies).toEqual([
      { model: NAME, prompt: "", stream: false, keep_alive: -1, options: { num_ctx: 8192 } },
      { model: NAME, prompt: "", stream: false, keep_alive: "5m" },
    ]);
  });

  it("tells a missing model and a full GPU apart", async () => {
    const load = () => loadModel(ollama.url, { name: NAME, keepAlive: "5m" }, open());
    ollama.generate = () => ({ status: 404, body: { error: "model not found" } });
    await expect(load()).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    ollama.generate = () => ({ status: 500, body: { error: "CUDA error: out of memory" } });
    await expect(load()).rejects.toMatchObject({ code: "ENGINE_OOM" });
    ollama.generate = () => ({ body: { hello: 1 } });
    await expect(load()).rejects.toMatchObject({ code: "ENGINE_ERROR" });
  });

  it("gives up on a silent engine", async () => {
    ollama.generate = async () => {
      await sleep(1_000);
      return { body: { done: true } };
    };
    await expect(
      loadModel(ollama.url, { name: NAME, keepAlive: "5m" }, open(), 50),
    ).rejects.toMatchObject({ code: "OP_FAILED", retryable: true });
  });
});
