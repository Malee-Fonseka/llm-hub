import type { ConnectorFrameInput } from "@llm-hub/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EngineError,
  type EngineAdapter,
  type EngineChatRequest,
  type EngineChunk,
} from "../src/engine/adapter.js";
import { DeltaCoalescer } from "../src/inference/coalescer.js";
import { InferenceRunner, MAX_REQUESTS } from "../src/inference/runner.js";
import type { RequestEnd } from "../src/history/store.js";
import { captureLogger } from "./helpers.js";

const ID = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
const ID2 = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6e";
const SECRET = "my PROMPT-TEXT";

const payload: EngineChatRequest = {
  model: "qwen3:1.7b",
  messages: [{ role: "user", content: SECRET }],
  options: { maxTokens: 16, numCtx: 4096 },
  keepAlive: "5m",
};

const done: EngineChunk = {
  type: "done",
  finishReason: "stop",
  usage: { promptTokens: 5, completionTokens: 2 },
  timings: { totalMs: 100, evalMs: 50 },
};

/** An engine driven by the test: push chunks, then end or fail. */
class ScriptedEngine implements EngineAdapter {
  readonly signals: AbortSignal[] = [];
  private readonly queue: (EngineChunk | Error)[] = [];
  private wake: (() => void) | undefined;

  listModels() {
    return Promise.resolve([]);
  }

  loadedModels() {
    return Promise.resolve([]);
  }

  unloadAll() {
    return Promise.resolve(0);
  }

  pull() {
    return Promise.resolve();
  }

  remove() {
    return Promise.resolve();
  }

  load() {
    return Promise.resolve();
  }

  unload() {
    return Promise.resolve();
  }

  push(item: EngineChunk | Error): void {
    this.queue.push(item);
    this.wake?.();
  }

  async *chat(_request: EngineChatRequest, signal: AbortSignal): AsyncGenerator<EngineChunk> {
    this.signals.push(signal);
    for (;;) {
      if (signal.aborted) throw new Error("aborted");
      const item = this.queue.shift();
      if (item === undefined) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          signal.addEventListener("abort", () => {
            resolve();
          });
        });
        continue;
      }
      if (item instanceof Error) throw item;
      yield item;
      if (item.type === "done") return;
    }
  }
}

function setup(sendResult = true) {
  const engine = new ScriptedEngine();
  const sent: ConnectorFrameInput[] = [];
  const { log, lines } = captureLogger();
  let now = 1_000;
  const ends: RequestEnd[] = [];
  const runner = new InferenceRunner({
    engine,
    send: (frame) => {
      sent.push(frame);
      return sendResult;
    },
    log,
    onEnd: (end) => ends.push(end),
    coalesceMs: 20,
    now: () => now,
  });
  return {
    engine,
    sent,
    ends,
    lines,
    runner,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const request = (id = ID) => ({ type: "inference.request", id, ts: 1, payload }) as const;
const cancel = (id = ID) =>
  ({ type: "inference.cancel", id, ts: 1, payload: { reason: "client_disconnected" } }) as const;
const terminal = (frames: ConnectorFrameInput[]) =>
  frames.filter((f) => f.type === "inference.done" || f.type === "inference.error");

afterEach(() => {
  vi.useRealTimers();
});

describe("InferenceRunner", () => {
  it("reports each end once, with the time to the first token", async () => {
    const { engine, ends, runner, advance } = setup();
    runner.handleRequest(request());
    advance(300);
    engine.push({ type: "delta", reasoning: "THOUGHT-TEXT" });
    await vi.waitFor(() => {
      expect(engine.signals).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    advance(200);
    engine.push({ type: "delta", content: "ANSWER-TEXT" });
    engine.push(done);
    await vi.waitFor(() => {
      expect(ends).toHaveLength(1);
    });
    runner.handleCancel(cancel());
    runner.abortAll();
    expect(ends).toEqual([
      {
        model: "qwen3:1.7b",
        outcome: "stop",
        promptTokens: 5,
        completionTokens: 2,
        firstTokenMs: 300,
        totalMs: 500,
        loadMs: null,
      },
    ]);
  });

  it("reports a request whose answer could not be sent as disconnected", async () => {
    const { engine, ends, runner } = setup(false);
    runner.handleRequest(request());
    engine.push({ type: "delta", content: "ANSWER-TEXT" });
    await vi.waitFor(() => {
      expect(ends).toMatchObject([{ outcome: "disconnected", completionTokens: null }]);
    });
  });

  it("refuses more requests than a hub ever sends at once", () => {
    const { engine, sent, runner } = setup();
    const id = (n: number) => `0193b7f2-6c1e-7a3b-8c4d-${String(n).padStart(12, "0")}`;
    for (let n = 0; n < MAX_REQUESTS + 2; n++) runner.handleRequest(request(id(n)));
    expect(engine.signals).toHaveLength(MAX_REQUESTS);
    expect(sent).toMatchObject([
      { type: "inference.error", id: id(MAX_REQUESTS), payload: { code: "QUEUE_FULL" } },
      { type: "inference.error", id: id(MAX_REQUESTS + 1), payload: { code: "QUEUE_FULL" } },
    ]);
    runner.handleCancel(cancel(id(0)));
    runner.handleRequest(request(id(99)));
    expect(engine.signals).toHaveLength(MAX_REQUESTS + 1);
    runner.abortAll();
  });

  it("streams deltas, then one done, and forgets the request", async () => {
    const { engine, sent, runner, lines } = setup();
    runner.handleRequest(request());
    engine.push({ type: "delta", content: "ANSWER" });
    engine.push({ type: "delta", content: "-TEXT", reasoning: "THOUGHT-TEXT" });
    engine.push(done);
    await vi.waitFor(() => {
      expect(runner.activeCount).toBe(0);
    });
    expect(sent).toEqual([
      {
        type: "inference.delta",
        id: ID,
        payload: { content: "ANSWER-TEXT", reasoning: "THOUGHT-TEXT" },
      },
      { type: "inference.done", id: ID, payload: done },
    ]);
    expect(lines.join("")).not.toContain(SECRET);
    expect(lines.join("")).not.toContain("ANSWER");
  });

  it("sends inference.error for an engine error", async () => {
    const { engine, sent, runner } = setup();
    runner.handleRequest(request());
    engine.push({ type: "delta", content: "ANSWER-TEXT" });
    engine.push(new EngineError("ENGINE_OOM", "CUDA error: out of memory", false));
    await vi.waitFor(() => {
      expect(terminal(sent)).toHaveLength(1);
    });
    expect(sent.at(-1)).toEqual({
      type: "inference.error",
      id: ID,
      payload: { code: "ENGINE_OOM", message: "CUDA error: out of memory", retryable: false },
    });
  });

  it("maps an unexpected error to ENGINE_ERROR without leaking its text", async () => {
    const { engine, sent, runner } = setup();
    runner.handleRequest(request());
    engine.push(new TypeError("internal detail"));
    await vi.waitFor(() => {
      expect(terminal(sent)).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      type: "inference.error",
      payload: { code: "ENGINE_ERROR", message: "connector error while running the request" },
    });
  });

  it("cancels: aborts the engine and sends exactly one cancelled done", async () => {
    const { engine, sent, runner, advance } = setup();
    runner.handleRequest(request());
    engine.push({ type: "delta", content: "abc" });
    await vi.waitFor(() => {
      expect(engine.signals).toHaveLength(1);
    });
    advance(250);
    runner.handleCancel(cancel());
    engine.push(done); // a late done must not produce a second terminal frame
    await vi.waitFor(() => {
      expect(engine.signals[0]?.aborted).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(terminal(sent)).toEqual([
      {
        type: "inference.done",
        id: ID,
        payload: {
          finishReason: "cancelled",
          usage: { promptTokens: 0, completionTokens: 0 },
          timings: { totalMs: 250 },
        },
      },
    ]);
    // The buffered "abc" is discarded, never sent after the terminal frame.
    expect(sent.at(-1)?.type).toBe("inference.done");
    expect(runner.activeCount).toBe(0);
  });

  it("ignores a cancel for an unknown request and a duplicate request id", async () => {
    const { engine, sent, runner, lines } = setup();
    runner.handleCancel(cancel(ID2));
    runner.handleRequest(request());
    runner.handleRequest(request());
    expect(lines.join("")).toContain("duplicate inference.request ignored");
    engine.push(done);
    await vi.waitFor(() => {
      expect(terminal(sent)).toHaveLength(1);
    });
    expect(engine.signals).toHaveLength(1);
  });

  it("aborts every request on disconnect and sends nothing", async () => {
    const { engine, sent, runner } = setup();
    runner.handleRequest(request(ID));
    runner.handleRequest(request(ID2));
    await vi.waitFor(() => {
      expect(engine.signals).toHaveLength(2);
    });
    runner.abortAll();
    expect(engine.signals.every((s) => s.aborted)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sent).toEqual([]);
    expect(runner.activeCount).toBe(0);
  });

  it("aborts the request when a delta cannot be sent", async () => {
    const { engine, runner } = setup(false);
    runner.handleRequest(request());
    engine.push({ type: "delta", content: "x" });
    await vi.waitFor(() => {
      expect(engine.signals[0]?.aborted).toBe(true);
    });
    expect(runner.activeCount).toBe(0);
  });
});

describe("DeltaCoalescer", () => {
  it("merges deltas within the window and flushes on demand", () => {
    vi.useFakeTimers();
    const emitted: unknown[] = [];
    const coalescer = new DeltaCoalescer((d) => emitted.push(d), 50);
    coalescer.push({ content: "a" });
    vi.advanceTimersByTime(20);
    coalescer.push({ content: "b", reasoning: "r" });
    vi.advanceTimersByTime(29);
    expect(emitted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([{ content: "ab", reasoning: "r" }]);
    coalescer.push({ content: "c" });
    coalescer.flush();
    expect(emitted).toEqual([{ content: "ab", reasoning: "r" }, { content: "c" }]);
    vi.advanceTimersByTime(100);
    expect(emitted).toHaveLength(2);
  });

  it("drops empty deltas and discards on request", () => {
    vi.useFakeTimers();
    const emitted: unknown[] = [];
    const coalescer = new DeltaCoalescer((d) => emitted.push(d), 50);
    coalescer.push({ content: "" });
    coalescer.flush();
    coalescer.push({ content: "lost" });
    coalescer.discard();
    vi.advanceTimersByTime(100);
    expect(emitted).toEqual([]);
  });
});
