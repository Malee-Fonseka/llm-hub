import { setTimeout as delay } from "node:timers/promises";
import type { ConnectorFrameInput } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError, type PullProgress } from "../src/engine/adapter.js";
import { ProgressThrottle } from "../src/ops/progress.js";
import { MAX_WAITING_OPS, OpQueue, type OpFrame } from "../src/ops/queue.js";
import { captureLogger } from "./helpers.js";

const opId = (n: number) => `0193b7f2-6c1e-7a3b-8c4d-00000000000${String(n)}`;
const frame = (n: number, kind: "pull" | "delete" | "load" | "unload", name = "m:1b"): OpFrame => {
  const about = { id: opId(n), ts: 1 };
  return kind === "load"
    ? { ...about, type: "model.load", payload: { name, keepAlive: "5m" } }
    : { ...about, type: `model.${kind}`, payload: { name } };
};

interface Call {
  readonly name: string;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: PullProgress) => void;
  finish(error?: Error): void;
}

/** A queue on an engine whose calls the test ends by hand. `log` holds everything in order. */
function setup() {
  const events: string[] = [];
  const frames: ConnectorFrameInput[] = [];
  const calls: Call[] = [];
  const call = (
    op: string,
    name: string,
    signal: AbortSignal,
    onProgress?: (progress: PullProgress) => void,
  ) =>
    new Promise<void>((resolve, reject) => {
      events.push(`${op} ${name}`);
      const fail = (error: unknown) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      signal.addEventListener("abort", () => {
        fail(signal.reason);
      });
      calls.push({
        name,
        signal,
        ...(onProgress === undefined ? {} : { onProgress }),
        finish: (error) => {
          if (error === undefined) resolve();
          else fail(error);
        },
      });
    });
  const { log, lines } = captureLogger();
  const queue = new OpQueue({
    engine: {
      pull: (name, signal, onProgress) => call("pull", name, signal, onProgress),
      remove: (name, signal) => call("delete", name, signal),
      load: ({ name }, signal) => call("load", name, signal),
      unload: (name, signal) => call("unload", name, signal),
    },
    send: (sent) => {
      frames.push(sent);
      if (sent.type === "op.result") events.push(`result ${String(sent.id.at(-1))}`);
      return true;
    },
    report: async () => {
      await delay(1);
      events.push("report");
    },
    log,
    progressIntervalMs: 250,
  });
  const results = () =>
    frames.flatMap((f) => (f.type === "op.result" ? [{ n: f.id.at(-1), ...f.payload }] : []));
  const started = (count: number) =>
    vi.waitFor(() => {
      expect(calls).toHaveLength(count);
    });
  const answered = (count: number) =>
    vi.waitFor(() => {
      expect(results()).toHaveLength(count);
    });
  const last = () => {
    const newest = calls.at(-1);
    if (newest === undefined) throw new Error("nothing was started");
    return newest;
  };
  return { queue, events, frames, results, started, answered, last, lines };
}

describe("OpQueue", () => {
  it("runs one operation at a time, in order, each answered after the new inventory", async () => {
    const { queue, events, started, answered, last } = setup();
    queue.add(frame(1, "pull", "a"));
    queue.add(frame(2, "load", "b"));
    queue.add(frame(3, "unload", "c"));
    queue.add(frame(4, "delete", "d"));
    for (let n = 1; n <= 4; n++) {
      await started(n);
      await delay(10); // the next one would have started by now
      expect(events.filter((e) => /^(pull|load|unload|delete)/.test(e))).toHaveLength(n);
      last().finish();
      await answered(n);
    }
    expect(events).toEqual([
      ...["pull a", "report", "result 1"],
      ...["load b", "report", "result 2"],
      ...["unload c", "report", "result 3"],
      ...["delete d", "report", "result 4"],
    ]);
  });

  it("answers a failure with a code, hides unexpected ones, and goes on", async () => {
    const { queue, results, started, answered, last, lines } = setup();
    const errors = [
      new EngineError("ENGINE_ERROR", "disk full", false),
      new EngineError("MODEL_NOT_FOUND", "no such model", false),
      new EngineError("ENGINE_OOM", "out of memory", false),
      new TypeError("x is undefined"),
    ];
    for (const [i, error] of errors.entries()) {
      queue.add(frame(i + 1, "load"));
      await started(i + 1);
      last().finish(error);
      await answered(i + 1);
    }
    expect(results()).toEqual([
      { n: "1", ok: false, code: "OP_FAILED", message: "disk full" },
      { n: "2", ok: false, code: "MODEL_NOT_FOUND", message: "no such model" },
      { n: "3", ok: false, code: "ENGINE_OOM", message: "out of memory" },
      { n: "4", ok: false, code: "OP_FAILED", message: "connector error" },
    ]);
    expect(lines.join()).toContain("x is undefined");
  });

  it("downloads only from known places, and says why it does not", async () => {
    const { queue, results, events, answered } = setup();
    queue.add(frame(1, "pull", "router.home/library/x:1"));
    await answered(1);
    expect(results()).toMatchObject([
      { ok: false, code: "OP_FAILED", message: expect.stringContaining("router.home") as string },
    ]);
    expect(events).not.toContain("pull router.home/library/x:1");
    // A model that is there already can still be used and deleted.
    queue.add(frame(2, "delete", "router.home/library/x:1"));
    await vi.waitFor(() => {
      expect(events).toContain("delete router.home/library/x:1");
    });
  });

  it("refuses more waiting operations than a hub ever sends", async () => {
    const { queue, results, started, last, answered } = setup();
    queue.add(frame(1, "load"));
    for (let i = 0; i < MAX_WAITING_OPS; i++) queue.add(frame(2, "unload"));
    expect(results()).toEqual([]);
    queue.add(frame(3, "unload"));
    expect(results()).toMatchObject([{ n: "3", ok: false, code: "QUEUE_FULL" }]);
    await started(1);
    last().finish();
    await answered(2);
    queue.abortAll();
  });

  it("sends the newest progress, and none after the result", async () => {
    const { queue, frames, started, answered, last } = setup();
    queue.add(frame(1, "pull"));
    await started(1);
    const { onProgress } = last();
    onProgress?.({ status: "", completed: 0, total: 9 });
    for (let completed = 1; completed <= 5; completed++) {
      onProgress?.({ status: "x".repeat(300), completed, total: 9 });
    }
    await vi.waitFor(
      () => {
        expect(frames).toHaveLength(2);
      },
      { interval: 5 },
    );
    onProgress?.({ status: "late" });
    last().finish();
    await answered(1);
    await delay(300);
    expect(frames).toEqual([
      { type: "op.progress", id: opId(1), payload: { status: "working", completed: 0, total: 9 } },
      {
        type: "op.progress",
        id: opId(1),
        payload: { status: "x".repeat(256), completed: 5, total: 9 },
      },
      { type: "op.result", id: opId(1), payload: { ok: true } },
    ]);
  });

  it("cancels a running or a waiting operation, and ignores an unknown one", async () => {
    const { queue, events, results, started, answered, last } = setup();
    queue.add(frame(1, "pull", "a"));
    queue.add(frame(2, "pull", "b"));
    queue.add(frame(3, "pull", "c"));
    await started(1);
    queue.cancel(opId(9));
    queue.cancel(opId(2));
    await answered(1);
    queue.cancel(opId(1));
    await started(2);
    expect(last().name).toBe("c");
    last().finish();
    await answered(3);
    queue.cancel(opId(3));
    const cancelled = { ok: false, code: "CANCELLED", message: "cancelled" };
    expect(results()).toEqual([
      { n: "2", ...cancelled },
      { n: "1", ...cancelled },
      { n: "3", ok: true },
    ]);
    expect(events).not.toContain("pull b");
  });

  it("stops loads for a pause, but not a download", async () => {
    const { queue, results, started, answered, last } = setup();
    queue.add(frame(1, "pull", "a"));
    queue.add(frame(2, "load", "b"));
    await started(1);
    await queue.cancelLoads(); // does not wait for the download
    const paused = { ok: false, code: "CANCELLED", message: "the node was paused" };
    expect(results()).toEqual([{ n: "2", ...paused }]);
    last().finish();
    await answered(2);

    queue.add(frame(3, "load", "c"));
    await started(2);
    await queue.cancelLoads();
    expect(last().signal.aborted).toBe(true);
    await answered(3);
    expect(results().slice(1)).toEqual([
      { n: "1", ok: true },
      { n: "3", ...paused },
    ]);
  });

  it("stops everything without an answer on a disconnect, then works again", async () => {
    const { queue, events, results, started, answered, last } = setup();
    queue.add(frame(1, "pull", "a"));
    queue.add(frame(2, "load", "b"));
    await started(1);
    queue.abortAll();
    expect(last().signal.aborted).toBe(true);
    queue.add(frame(3, "unload", "c"));
    await started(2);
    last().finish();
    await answered(1);
    expect(results()).toEqual([{ n: "3", ok: true }]);
    expect(events).toEqual(["pull a", "unload c", "report", "result 3"]);
  });

  it("does not answer when the connection is lost after the work was done", async () => {
    const { queue, events, results, started, last } = setup();
    queue.add(frame(1, "pull", "a"));
    await started(1);
    last().finish();
    await Promise.resolve();
    queue.abortAll();
    await delay(20);
    expect(results()).toEqual([]);
    expect(events[0]).toBe("pull a");
  });
});

describe("ProgressThrottle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends at most twice a second, and the newest value", () => {
    const sent: (number | undefined)[] = [];
    const throttle = new ProgressThrottle((p) => sent.push(p.completed));
    for (let i = 0; i < 100; i++) {
      throttle.push({ status: "pulling", completed: i });
      vi.advanceTimersByTime(20);
    }
    expect(sent).toEqual([0, 24, 49, 74, 99]);
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(5);
    throttle.push({ status: "pulling", completed: 100 });
    expect(sent.at(-1)).toBe(100);
  });
});
