import type { EnqueueBody, HubEvent, HubFrameInput } from "@llm-hub/protocol";
import { describe, expect, it } from "vitest";
import { ANSWER_MAX_BYTES, DEFAULT_TIMEOUTS, KEEP_ALIVE_MS } from "../src/hub/config.js";
import { encodeEventsFormat } from "../src/hub/encoders/events.js";
import { encoderFor } from "../src/hub/encoders/index.js";
import { effectiveTimeouts, InferenceManager, type EventSink } from "../src/hub/inference.js";
import { ResponseSink } from "../src/hub/response-sink.js";
import { PriorityQueue } from "../src/hub/queue.js";
import type { RequestEnd } from "../src/services/usage.js";
import { RateLimiter } from "../src/lib/rate-limiter.js";

const KEY = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
const OTHER_KEY = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6e";
const ids = Array.from(
  { length: 12 },
  (_, i) => `0193b7f2-6c1e-7a3b-8c4d-${String(i).padStart(12, "0")}`,
);
const id = (i: number): string => ids[i] ?? "";

function body(i: number, extra: Partial<EnqueueBody> = {}): EnqueueBody {
  return {
    requestId: id(i),
    priority: "api",
    model: "qwen3:1.7b",
    messages: [{ role: "user", content: "PROMPT-TEXT" }],
    options: { maxTokens: 16, numCtx: 4096 },
    keepAlive: "5m",
    output: { format: "events" },
    ...extra,
  };
}

/** A clock and scheduler the test moves by hand. */
class FakeTime {
  now = 1_000;
  private timers: { at: number; fn: () => void; live: boolean }[] = [];

  schedule = (fn: () => void, ms: number): (() => void) => {
    const timer = { at: this.now + ms, fn, live: true };
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  };

  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.now = due.at;
      due.live = false;
      due.fn();
    }
    this.now = end;
  }
}

class RecordingSink implements EventSink {
  readonly events: HubEvent[] = [];
  closed = false;

  event(event: HubEvent): void {
    if (this.closed) throw new Error("event after close");
    this.events.push(event);
  }

  close(): void {
    if (this.closed) throw new Error("closed twice");
    this.closed = true;
  }

  get terminals(): HubEvent[] {
    return this.events.filter((e) => e.type === "done" || e.type === "error");
  }
}

function setup(options: { sendOk?: boolean; concurrency?: number } = {}) {
  const time = new FakeTime();
  const sent: HubFrameInput[] = [];
  const state = {
    connection: "conn-1" as string | undefined,
    sendOk: options.sendOk ?? true,
    concurrency: options.concurrency ?? 1,
  };
  const logs: string[] = [];
  const ends: RequestEnd[] = [];
  const manager = new InferenceManager({
    send: (frame) => {
      if (!state.sendOk) return false;
      sent.push(frame);
      return true;
    },
    currentConnection: () => state.connection,
    concurrency: () => state.concurrency,
    now: () => time.now,
    schedule: time.schedule,
    log: (level, msg, fields) => logs.push(JSON.stringify({ level, msg, ...fields })),
    ended: (end) => ends.push(end),
  });
  const sinks = new Map<string, RecordingSink>();
  const submit = (b: EnqueueBody, paused = false) => {
    const admission = manager.admit(b, { paused });
    if (admission.ok) {
      const sink = new RecordingSink();
      sinks.set(b.requestId, sink);
      manager.accept(b, sink);
    }
    return admission;
  };
  const sink = (i: number): RecordingSink => {
    const found = sinks.get(id(i));
    if (found === undefined) throw new Error(`no sink for ${String(i)}`);
    return found;
  };
  const frames = (type: string) => sent.filter((f) => f.type === type);
  const delta = (i: number, content: string) => {
    manager.onConnectorFrame({
      ts: 1,
      type: "inference.delta",
      id: id(i),
      payload: { content },
    });
  };
  const done = (i: number) => {
    manager.onConnectorFrame({
      ts: 1,
      type: "inference.done",
      id: id(i),
      payload: {
        finishReason: "stop",
        usage: { promptTokens: 5, completionTokens: 2 },
        timings: { totalMs: 90, loadMs: 10, evalMs: 50 },
      },
    });
  };
  return { time, sent, state, logs, ends, manager, submit, sink, sinks, frames, delta, done };
}

describe("InferenceManager", () => {
  it("streams start, deltas and done with hub timings, then forgets the request", () => {
    const t = setup();
    expect(t.submit(body(0))).toEqual({ ok: true });
    expect(t.frames("inference.request")).toEqual([
      {
        type: "inference.request",
        id: id(0),
        payload: {
          model: "qwen3:1.7b",
          messages: [{ role: "user", content: "PROMPT-TEXT" }],
          options: { maxTokens: 16, numCtx: 4096 },
          keepAlive: "5m",
        },
      },
    ]);
    t.time.advance(300);
    t.delta(0, "Hel");
    t.time.advance(100);
    t.delta(0, "lo");
    t.done(0);
    expect(t.sink(0).events).toEqual([
      { type: "start", requestId: id(0), queueMs: 0 },
      { type: "delta", content: "Hel" },
      { type: "delta", content: "lo" },
      {
        type: "done",
        finishReason: "stop",
        usage: { promptTokens: 5, completionTokens: 2 },
        timings: { queueMs: 0, ttftMs: 300, totalMs: 400, loadMs: 10, evalMs: 50 },
      },
    ]);
    expect(t.sink(0).closed).toBe(true);
    expect(t.manager.stats).toEqual({ inFlight: 0, waiting: 0 });
    expect(t.logs.join("")).not.toContain("PROMPT-TEXT");
  });

  it("rejects in order: duplicate, offline, paused, rate limit, queue full", () => {
    const t = setup();
    t.submit(body(0));
    expect(t.submit(body(0))).toMatchObject({ status: 409, rejection: { code: "PROTOCOL_ERROR" } });
    t.state.connection = undefined;
    expect(t.submit(body(1), true)).toMatchObject({
      status: 503,
      rejection: { code: "NODE_OFFLINE", logged: false },
    });
    t.state.connection = "conn-1";
    expect(t.submit(body(1), true)).toMatchObject({ rejection: { code: "NODE_PAUSED" } });
    for (let i = 1; i <= 8; i++) expect(t.submit(body(i)).ok).toBe(true);
    expect(t.manager.stats).toEqual({ inFlight: 1, waiting: 8 });
    expect(t.submit(body(9))).toEqual({
      ok: false,
      status: 503,
      rejection: {
        code: "QUEUE_FULL",
        message: "The queue is full",
        retryAfterSec: 10,
        logged: false,
      },
    });
  });

  it("rate-limits per key with retryAfterSec, counting accepted requests only", () => {
    const t = setup();
    const limited = (i: number) => body(i, { apiKeyId: KEY, rpmLimit: 2 });
    expect(t.submit(limited(0)).ok).toBe(true);
    t.time.advance(20_000);
    expect(t.submit(limited(1)).ok).toBe(true);
    expect(t.submit(limited(2))).toMatchObject({
      status: 429,
      rejection: { code: "RATE_LIMITED", retryAfterSec: 40 },
    });
    t.time.advance(40_000);
    expect(t.submit(limited(2)).ok).toBe(true);
  });

  it("lets four requests of one key wait, and the others have the rest", () => {
    const t = setup();
    const busy = (i: number) => body(i, { apiKeyId: KEY, rpmLimit: 100 });
    for (let i = 0; i <= 4; i++) expect(t.submit(busy(i)).ok).toBe(true);
    const refused = {
      ok: false,
      status: 429,
      rejection: {
        code: "KEY_QUEUE_FULL",
        message: "This API key already has 4 requests waiting",
        retryAfterSec: 10,
        logged: false,
      },
    };
    expect(t.submit(busy(5))).toEqual(refused);
    for (const i of [6, 7, 8]) {
      expect(t.submit(body(i, { apiKeyId: OTHER_KEY })).ok).toBe(true);
    }
    expect(t.submit(body(9, { priority: "interactive" })).ok).toBe(true);
    expect(t.manager.stats).toEqual({ inFlight: 1, waiting: 8 });
    expect(t.submit(busy(5))).toEqual(refused); // full as well, but this says what the key can change
    expect(t.submit(body(10, { apiKeyId: OTHER_KEY }))).toMatchObject({
      rejection: { code: "QUEUE_FULL" },
    });
  });

  it("gives the place back when a waiting request leaves, times out or starts", () => {
    const t = setup();
    const busy = (i: number) =>
      body(i, { apiKeyId: KEY, timeouts: { queueMs: i === 2 ? 500 : 9_000 } });
    for (let i = 0; i <= 4; i++) t.submit(busy(i));
    const next = (i: number) => {
      expect(t.submit(busy(i)).ok).toBe(true);
      expect(t.submit(busy(11))).toMatchObject({ rejection: { code: "KEY_QUEUE_FULL" } });
    };
    t.manager.clientCancelled(id(1));
    next(5);
    t.time.advance(500);
    next(6);
    t.done(0);
    next(7);
  });

  it("lets the keys take turns, also when one always sends more", () => {
    const t = setup();
    const order = () =>
      t.frames("inference.request").map((f) => ids.indexOf("id" in f ? f.id : ""));
    const a = (i: number) => t.submit(body(i, { apiKeyId: KEY }));
    const b = (i: number) => t.submit(body(i, { apiKeyId: OTHER_KEY }));
    for (const i of [0, 1, 2, 3]) a(i);
    b(4);
    b(5);
    t.submit(body(6, { priority: "interactive" }));
    t.done(0);
    a(7);
    for (const i of [6, 4, 1, 5, 2]) t.done(i);
    expect(order()).toEqual([0, 6, 4, 1, 5, 2, 3]);
  });

  it("starts every request, also with other models and two at once", () => {
    const t = setup({ concurrency: 2 });
    const running = () =>
      t.frames("inference.request").map((f) => ids.indexOf("id" in f ? f.id : ""));
    const small = (i: number, apiKeyId: string) => t.submit(body(i, { apiKeyId }));
    small(0, KEY);
    small(1, KEY);
    t.submit(body(2, { apiKeyId: OTHER_KEY, model: "gemma3:1b" }));
    small(3, KEY);
    t.done(0);
    small(4, KEY); // the same model runs, but it is the other key's turn
    expect(running()).toEqual([0, 1]);
    t.done(1);
    expect(running()).toEqual([0, 1, 2]);
    small(5, OTHER_KEY);
    t.done(2);
    expect(running()).toEqual([0, 1, 2, 3, 5]);
    t.done(3);
    expect(running()).toEqual([0, 1, 2, 3, 5, 4]);
  });

  it("runs interactive requests before api ones, each lane in order", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.submit(body(2));
    t.submit(body(3, { priority: "interactive" }));
    const order = () => t.frames("inference.request").map((f) => ("id" in f ? f.id : ""));
    expect(order()).toEqual([id(0)]);
    t.done(0);
    t.done(3);
    t.done(1);
    expect(order()).toEqual([id(0), id(3), id(1), id(2)]);
  });

  it("times out in the queue without telling the connector", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1, { timeouts: { queueMs: 500 } }));
    t.time.advance(500);
    expect(t.sink(1).events).toEqual([
      {
        type: "error",
        code: "QUEUE_TIMEOUT",
        message: "Timed out waiting in the queue",
        retryable: true,
      },
    ]);
    expect(t.frames("inference.cancel")).toEqual([]);
  });

  it.each([
    ["first token", { firstTokenMs: 100 }, 0, "TIMEOUT_FIRST_TOKEN"],
    ["idle", { idleMs: 100 }, 1, "TIMEOUT_IDLE"],
  ] as const)(
    "on a %s timeout cancels on the connector, fails the stream and runs the next",
    (_label, timeouts, deltas, code) => {
      const t = setup();
      t.submit(body(0, { timeouts }));
      t.submit(body(1));
      for (let i = 0; i < deltas; i++) t.delta(0, "x");
      t.time.advance(100);
      expect(t.frames("inference.cancel")).toEqual([
        { type: "inference.cancel", id: id(0), payload: { reason: "timeout" } },
      ]);
      expect(t.sink(0).terminals).toMatchObject([{ type: "error", code }]);
      expect(t.frames("inference.request")).toHaveLength(2);
    },
  );

  it("ends an answer that is too long, also one of thoughts only", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.delta(0, "a".repeat(ANSWER_MAX_BYTES - 3));
    t.delta(0, "€"); // 3 bytes
    expect(t.sink(0).terminals).toEqual([]);
    const payload = { reasoning: "x" };
    t.manager.onConnectorFrame({ ts: 1, type: "inference.delta", id: id(0), payload });
    expect(t.sink(0).terminals).toMatchObject([{ type: "error", code: "PROTOCOL_ERROR" }]);
    expect(t.sink(0).events).toHaveLength(4); // start, two pieces, the error
    expect(t.frames("inference.cancel")).toHaveLength(1);
    expect(t.frames("inference.request")).toHaveLength(2);
    expect(t.ends[0]?.writtenBytes).toBe(ANSWER_MAX_BYTES + 1);
  });

  it("resets the idle timer on every delta and enforces the max duration", () => {
    const t = setup();
    t.submit(body(0, { timeouts: { idleMs: 100, maxMs: 450 } }));
    for (let i = 0; i < 4; i++) {
      t.delta(0, "x");
      t.time.advance(90);
    }
    expect(t.sink(0).terminals).toEqual([]);
    t.delta(0, "x");
    t.time.advance(90);
    expect(t.sink(0).terminals).toMatchObject([{ code: "TIMEOUT_MAX_DURATION", retryable: false }]);
  });

  it("drops a queued request on client cancel, telling nobody", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.manager.clientCancelled(id(1));
    expect(t.sink(1)).toMatchObject({ events: [], closed: true });
    t.done(0);
    expect(t.frames("inference.request")).toHaveLength(1);
  });

  it("cancels a running request on the connector and ignores its late frames", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.delta(0, "a");
    t.manager.clientCancelled(id(0));
    expect(t.frames("inference.cancel")).toEqual([
      { type: "inference.cancel", id: id(0), payload: { reason: "client_disconnected" } },
    ]);
    expect(t.sink(0).terminals).toEqual([]);
    expect(t.sink(0).closed).toBe(true);
    // The slot is free at once: the next request runs.
    expect(t.frames("inference.request")).toHaveLength(2);
    t.delta(0, "late");
    t.done(0);
    t.manager.clientCancelled(id(0));
    expect(t.sink(0).events).toHaveLength(2);
    expect(t.sink(1).events).toEqual([{ type: "start", requestId: id(1), queueMs: 0 }]);
  });

  it("reports every accepted request once when it ends, with its timings", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.submit(body(2, { timeouts: { queueMs: 700 } }));
    t.submit(body(3), true); // refused: paused
    t.time.advance(200);
    t.delta(0, "x");
    t.time.advance(300);
    t.done(0);
    t.done(0);
    t.time.advance(200); // 2 times out in the queue
    t.manager.clientCancelled(id(1));
    const short = t.ends.map(({ body: b, terminal, queueMs, ttftMs, totalMs }) => [
      ids.indexOf(b.requestId),
      terminal?.type === "error" ? terminal.code : terminal?.type,
      { queueMs, ttftMs, totalMs },
    ]);
    expect(short).toEqual([
      [0, "done", { queueMs: 0, ttftMs: 200, totalMs: 500 }],
      [2, "QUEUE_TIMEOUT", { queueMs: 700, ttftMs: undefined, totalMs: 700 }],
      [1, undefined, { queueMs: 500, ttftMs: undefined, totalMs: 700 }],
    ]);
  });

  it("drops a request whose cancel arrived first, and only that one", () => {
    const t = setup();
    t.manager.clientCancelled(id(0));
    t.submit(body(0));
    expect(t.sink(0)).toMatchObject({ events: [], closed: true });
    expect(t.frames("inference.request")).toEqual([]);
    t.submit(body(1));
    expect(t.frames("inference.request")).toMatchObject([{ id: id(1) }]);
  });

  it("remembers only the last 50 early cancels", () => {
    const t = setup();
    t.manager.clientCancelled(id(0));
    for (let i = 0; i < 50; i++) t.manager.clientCancelled(`other-${String(i)}`);
    t.submit(body(0));
    expect(t.frames("inference.request")).toMatchObject([{ id: id(0) }]);
  });

  it("fails running and queued requests when the connector disconnects", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.state.connection = undefined;
    t.manager.connectionClosed("conn-1", false);
    for (const i of [0, 1]) {
      expect(t.sink(i).terminals).toEqual([
        {
          type: "error",
          code: "NODE_DISCONNECTED",
          message: "The node disconnected",
          retryable: true,
        },
      ]);
    }
  });

  it("starts nothing on a connection that is ending", () => {
    const t = setup({ concurrency: 2 });
    for (const i of [0, 1, 2, 3]) t.submit(body(i));
    expect(t.frames("inference.request")).toHaveLength(2);
    // The socket can still count as open when the hub hears of an error on it.
    t.manager.connectionClosed("conn-1", false);
    expect(t.frames("inference.request")).toHaveLength(2);
    expect(t.manager.stats).toEqual({ inFlight: 0, waiting: 0 });
    for (const i of [0, 1, 2, 3]) {
      expect(t.sink(i).terminals).toMatchObject([{ type: "error", code: "NODE_DISCONNECTED" }]);
    }
  });

  it("lets two run at once, and replaces the connector of both", () => {
    const t = setup({ concurrency: 2 });
    for (const i of [0, 1, 2, 3]) t.submit(body(i));
    t.delta(1, "b");
    t.delta(0, "a");
    t.state.connection = undefined; // the new connector has not said hello yet
    t.manager.connectionClosed("conn-1", true);
    expect(t.manager.stats).toEqual({ inFlight: 0, waiting: 2 });
    t.state.connection = "conn-2";
    t.manager.connectorReady();
    expect(t.frames("inference.request").map((f) => f.id)).toEqual([id(0), id(1), id(2), id(3)]);
    t.done(0); // late, from the old one
    for (const i of [2, 3]) t.done(i);
    expect(t.ends.map((end) => [end.body.requestId, end.terminal?.type])).toEqual([
      [id(0), "error"],
      [id(1), "error"],
      [id(2), "done"],
      [id(3), "done"],
    ]);
  });

  it("runs only requests for the same model and context length together", () => {
    const t = setup({ concurrency: 3 });
    const running = () => t.frames("inference.request").map((f) => f.id);
    const other = { model: "gemma3:1b" };
    t.submit(body(0));
    t.submit(body(1));
    t.submit(body(2, other));
    t.submit(body(3)); // would fit, but does not overtake
    expect(running()).toEqual([id(0), id(1)]);
    t.submit(body(4, { priority: "interactive", options: { maxTokens: 16, numCtx: 8192 } }));
    t.done(0);
    expect(running()).toHaveLength(2);
    t.done(1);
    expect(running().slice(2)).toEqual([id(4)]); // the chat first, alone
    t.done(4);
    expect(running().slice(3)).toEqual([id(2)]);
    t.submit(body(5, other));
    expect(running()).toHaveLength(4); // 3 is waiting before it
    t.done(2);
    expect(running().slice(4)).toEqual([id(3)]);
    t.done(3);
    expect(running().slice(5)).toEqual([id(5)]);
  });

  it("lets a waiting request go on when the one that did not fit leaves", () => {
    const t = setup({ concurrency: 2 });
    t.submit(body(0));
    t.submit(body(1, { model: "gemma3:1b" }));
    t.submit(body(2));
    t.manager.clientCancelled(id(1));
    expect(t.frames("inference.request").map((f) => f.id)).toEqual([id(0), id(2)]);
  });

  it("follows the number of the connector that is connected", () => {
    const t = setup({ concurrency: 2 });
    for (const i of [0, 1, 2, 3]) t.submit(body(i));
    t.state.connection = undefined;
    t.manager.connectionClosed("conn-1", true);
    t.state.connection = "conn-2";
    t.state.concurrency = 1;
    t.manager.connectorReady();
    expect(t.manager.stats).toEqual({ inFlight: 1, waiting: 1 });
  });

  it("frees one place for one end, whichever comes first", () => {
    for (const cancelFirst of [true, false]) {
      const t = setup({ concurrency: 2 });
      for (const i of [0, 1, 2, 3]) t.submit(body(i));
      const last = [
        () => {
          t.manager.clientCancelled(id(0));
        },
        () => {
          t.done(0);
        },
      ];
      for (const step of cancelFirst ? last : last.reverse()) step();
      expect(t.manager.stats).toEqual({ inFlight: 2, waiting: 1 });
      expect(t.ends).toHaveLength(1);
      expect(t.ends[0]?.terminal?.type).toBe(cancelFirst ? undefined : "done");
      expect(t.frames("inference.cancel")).toHaveLength(cancelFirst ? 1 : 0);
    }
  });

  it("keeps queued requests for the connector that replaced the old one", () => {
    const t = setup();
    t.submit(body(0));
    t.submit(body(1));
    t.state.connection = undefined; // the new socket has not sent hello yet
    t.manager.connectionClosed("conn-1", true);
    expect(t.sink(0).terminals).toMatchObject([{ code: "NODE_DISCONNECTED" }]);
    expect(t.sink(1).events).toEqual([]);
    t.state.connection = "conn-2";
    t.manager.connectorReady();
    expect(t.sink(1).events).toEqual([{ type: "start", requestId: id(1), queueMs: 0 }]);
    // A close of the old connection later fails nothing that runs on the new one.
    t.manager.connectionClosed("conn-1", true);
    expect(t.sink(1).terminals).toEqual([]);
  });

  it("fails with NODE_DISCONNECTED when the request cannot be sent", () => {
    const t = setup({ sendOk: false });
    t.submit(body(0));
    expect(t.sink(0).terminals).toMatchObject([{ code: "NODE_DISCONNECTED" }]);
  });

  it("passes engine errors through and refreshes the inventory on MODEL_NOT_FOUND", () => {
    const t = setup();
    t.submit(body(0));
    t.manager.onConnectorFrame({
      ts: 1,
      type: "inference.error",
      id: id(0),
      payload: { code: "MODEL_NOT_FOUND", message: "model 'x' not found", retryable: false },
    });
    expect(t.sink(0).terminals).toEqual([
      { type: "error", code: "MODEL_NOT_FOUND", message: "model 'x' not found", retryable: false },
    ]);
    expect(t.frames("node.refresh")).toHaveLength(1);
  });

  it("ends every request with exactly one terminal event", () => {
    const t = setup();
    for (let i = 0; i < 6; i++)
      t.submit(body(i, { timeouts: { queueMs: 1_000, idleMs: 50, firstTokenMs: 200 } }));
    t.delta(0, "a");
    t.manager.clientCancelled(id(2));
    t.time.advance(50); // 0 idles out, 1 starts
    t.done(1);
    t.time.advance(2_000);
    for (const [requestId, sink] of t.sinks) {
      expect(sink.closed, requestId).toBe(true);
      expect(sink.terminals.length, requestId).toBe(requestId === id(2) ? 0 : 1);
    }
  });
});

describe("effectiveTimeouts", () => {
  it("can only shorten the defaults", () => {
    expect(effectiveTimeouts(undefined)).toEqual(DEFAULT_TIMEOUTS);
    expect(effectiveTimeouts({ idleMs: 5, maxMs: 99_999_999 })).toEqual({
      ...DEFAULT_TIMEOUTS,
      idleMs: 5,
    });
  });
});

describe("PriorityQueue", () => {
  it("serves interactive first, keeps FIFO order, finds and removes by id", () => {
    const q = new PriorityQueue<{ id: string }>();
    q.push("api", { id: "a1" });
    q.push("interactive", { id: "i1" });
    q.push("api", { id: "a2" });
    expect(q.get("a2")).toEqual({ id: "a2" });
    expect(q.size).toBe(3);
    expect(q.remove("a1")).toEqual({ id: "a1" });
    expect(q.remove("nope")).toBeUndefined();
    expect(q.peek()).toEqual({ id: "i1" });
    expect(q.shift()).toEqual({ id: "i1" });
    expect(q.peek()).toEqual({ id: "a2" });
    q.push("api", { id: "a3" });
    expect(q.drain()).toEqual([{ id: "a2" }, { id: "a3" }]);
    expect(q.size).toBe(0);
  });
});

describe("PriorityQueue turns", () => {
  const queue = (...waiting: string[]) => {
    const q = new PriorityQueue<{ id: string }>();
    for (const id of waiting) q.push("api", { id }, id.charAt(0));
    return q;
  };

  it("go round between the callers, each one's own in order", () => {
    const q = queue("a1", "a2", "a3", "b1", "b2", "c1");
    const order: string[] = [];
    while (q.size > 0) {
      const next = q.peek();
      expect(q.shift()).toBe(next);
      order.push(next?.id ?? "");
    }
    expect(order).toEqual(["a1", "b1", "c1", "a2", "b2", "a3"]);
  });

  it("are not used up by a request that leaves or by a chat", () => {
    const q = queue("a1", "a2", "b1");
    q.push("interactive", { id: "chat" }, "b");
    expect(q.remove("a1")).toEqual({ id: "a1" });
    expect([q.waitingOf("a"), q.waitingOf("b"), q.waitingOf("c")]).toEqual([1, 1, 0]);
    expect([q.shift(), q.shift(), q.shift()].map((i) => i?.id)).toEqual(["chat", "a2", "b1"]);
  });

  it("are remembered for a caller that sends one at a time", () => {
    const q = queue("a1", "b1", "b2");
    expect(q.shift()?.id).toBe("a1");
    q.push("api", { id: "a2" }, "a");
    expect(q.shift()?.id).toBe("b1");
    expect(q.shift()?.id).toBe("a2");
  });
});

describe("RateLimiter", () => {
  it("allows up to the limit per window, per key", () => {
    const limiter = new RateLimiter(60_000);
    limiter.record("k", 0);
    limiter.record("k", 10_000);
    expect(limiter.check("k", 2, 10_000)).toEqual({ ok: false, retryAfterSec: 50 });
    expect(limiter.check("other", 2, 10_000)).toEqual({ ok: true });
    expect(limiter.check("k", 3, 10_000)).toEqual({ ok: true });
    expect(limiter.check("k", 2, 60_000)).toEqual({ ok: true });
    expect(limiter.check("k", 1, 69_999)).toEqual({ ok: false, retryAfterSec: 1 });
  });
});

describe("keeping a stream alive", () => {
  class LiveSink extends RecordingSink {
    beats = 0;
    keepAlive(): void {
      if (this.closed) throw new Error("beat after close");
      this.beats += 1;
    }
  }

  it("beats while queued, loading and answering, and never after the end", () => {
    const { manager, time, delta, done } = setup();
    const [first, second] = [new LiveSink(), new LiveSink()];
    manager.accept(body(1), first);
    manager.accept(body(2), second);
    time.advance(KEEP_ALIVE_MS * 3 - 1);
    expect([first.beats, second.beats]).toEqual([2, 2]);
    delta(1, "Hi");
    time.advance(KEEP_ALIVE_MS);
    done(1);
    time.advance(KEEP_ALIVE_MS);
    expect([first.beats, second.beats]).toEqual([3, 4]);
    manager.clientCancelled(id(2));
    time.advance(KEEP_ALIVE_MS * 5);
    expect([first.beats, second.beats]).toEqual([3, 4]);
  });

  it("does not hide a model that says nothing", () => {
    const { manager, time } = setup();
    const sink = new LiveSink();
    manager.accept(body(1), sink);
    time.advance(DEFAULT_TIMEOUTS.firstTokenMs);
    expect(sink.terminals).toMatchObject([{ type: "error", code: "TIMEOUT_FIRST_TOKEN" }]);
  });

  it("writes a comment in the chat format only", async () => {
    const formats = [
      { format: "chat", messageId: id(1), truncated: false },
      { format: "events" },
      { format: "openai-sse", publicModel: "m", includeUsage: false },
    ] as const;
    for (const output of formats) {
      const encoder = encoderFor(output, { requestId: KEY, now: 0 });
      const sink = new ResponseSink(encoder, () => undefined, false);
      sink.event({ type: "delta", content: "Hi" });
      sink.keepAlive();
      sink.close();
      sink.keepAlive();
      const text = await (await sink.response).text();
      expect(text.match(/^:.*$/gm)).toEqual(output.format === "chat" ? [": waiting"] : null);
    }
  });
});

describe("encoders", () => {
  it("writes events as SSE with the type as the event name", () => {
    expect(encodeEventsFormat({ type: "delta", content: "Hi" })).toBe(
      'event: delta\ndata: {"type":"delta","content":"Hi"}\n\n',
    );
  });

  it("writes the chat stream of API.md, without the engine's own error codes", () => {
    const output = { format: "chat", messageId: id(1), truncated: true } as const;
    const encoder = encoderFor(output, { requestId: KEY, now: 0 });
    expect(encoder).toMatchObject({ deferred: false });
    const usage = { promptTokens: 12, completionTokens: 3 };
    const events: HubEvent[] = [
      { type: "start", requestId: KEY, queueMs: 7 },
      { type: "delta", reasoning: "Hm\n" },
      { type: "delta", content: "Hel" },
      {
        type: "done",
        finishReason: "length",
        usage,
        timings: { queueMs: 7, ttftMs: 420, totalMs: 1900, loadMs: 5, evalMs: 100 },
      },
      { type: "done", finishReason: "stop", usage, timings: { queueMs: 7, totalMs: 9 } },
      { type: "error", code: "NODE_DISCONNECTED", message: "Gone", retryable: true },
    ];
    expect(events.map((event) => encoder.encode(event))).toEqual([
      `event: start\ndata: {"requestId":"${KEY}","messageId":"${id(1)}","queueMs":7,"truncated":true}\n\n`,
      'event: delta\ndata: {"reasoning":"Hm\\n"}\n\n',
      'event: delta\ndata: {"content":"Hel"}\n\n',
      'event: done\ndata: {"finishReason":"length","usage":{"promptTokens":12,"completionTokens":3},"timings":{"ttftMs":420,"totalMs":1900,"tokensPerSec":30}}\n\n',
      'event: done\ndata: {"finishReason":"stop","usage":{"promptTokens":12,"completionTokens":3},"timings":{"totalMs":9,"tokensPerSec":null}}\n\n',
      'event: error\ndata: {"code":"node_disconnected","message":"Gone"}\n\n',
    ]);
  });
});

describe("the answer of a chat", () => {
  const chat = { conversationId: id(8), messageId: id(9), replyTo: id(7) };
  const record = { at: 1, source: "chat", requestedModel: "m" } as const;

  it("is handed over when the request ends, finished or not", () => {
    const { manager, submit, delta, done, ends } = setup();
    submit(body(1, { record: { ...record, chat } }));
    const reasoning = { ts: 1, type: "inference.delta", id: id(1), payload: { reasoning: "Hm" } };
    manager.onConnectorFrame(reasoning as Parameters<typeof manager.onConnectorFrame>[0]);
    delta(1, "Hel");
    delta(1, "lo");
    done(1);
    submit(body(2, { record: { ...record, chat } }));
    delta(2, "Par");
    manager.clientCancelled(id(2));
    delta(2, "late");
    submit(body(3, { record: { ...record, chat } }));
    manager.connectionClosed("conn-1", false);
    expect(ends.map((end) => end.answer)).toEqual([
      { content: "Hello", reasoning: "Hm" },
      { content: "Par", reasoning: "" },
      { content: "", reasoning: "" },
    ]);
  });

  it("is not kept for other requests", () => {
    const { submit, delta, done, ends } = setup();
    submit(body(1, { record }));
    delta(1, "Hello");
    done(1);
    expect(ends[0]).not.toHaveProperty("answer");
  });
});
