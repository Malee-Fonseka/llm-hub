import type {
  ConnectorFrame,
  EnqueueBody,
  HubEvent,
  HubFrameInput,
  HubRejection,
  InternalCode,
} from "@llm-hub/protocol";
import { utf8Bytes } from "../lib/encoding.js";
import { RateLimiter } from "../lib/rate-limiter.js";
import type { LogFields, LogLevel } from "../log.js";
import type { RequestEnd } from "../services/usage.js";
import {
  ANSWER_MAX_BYTES,
  DEFAULT_TIMEOUTS,
  KEEP_ALIVE_MS,
  MAX_WAITING,
  MAX_WAITING_PER_KEY,
  QUEUE_FULL_RETRY_AFTER_SEC,
} from "./config.js";
import { PriorityQueue } from "./queue.js";

// The life of an inference request inside NodeHub (CONNECTOR_PROTOCOL.md §6, §9; ADR-011,
// ADR-015): accept or reject, queue, dispatch to the connector, relay its frames, enforce the
// timers, cancel, and end every stream with exactly one `done` or `error`. Kept apart from the DO
// class so it runs in unit tests with a fake socket, clock and timers.

/** Where a request's events go: the client response stream, already encoded by NodeHub. */
export interface EventSink {
  event(event: HubEvent): void;
  close(): void;
  /** Called every `KEEP_ALIVE_MS` from acceptance to the end, also while queued. */
  keepAlive?(): void;
}

export interface InferenceDeps {
  /** Sends to the current connector socket; false when there is none or the send failed. */
  send(frame: HubFrameInput): boolean;
  /** The id of the open, hello'd and present connector connection, or undefined when offline. */
  currentConnection(): string | undefined;
  /** Requests that the current connector may run at once. */
  concurrency(): number;
  now(): number;
  /** Runs `fn` after `ms`; returns a function that cancels it. */
  schedule(fn: () => void, ms: number): () => void;
  log(level: LogLevel, msg: string, fields?: LogFields): void;
  /** Called once for every accepted request, after its stream was closed. */
  ended(end: RequestEnd): void;
  /** Default: `MAX_WAITING`. */
  maxWaiting?: number;
}

/** Remembered early cancels; most are for requests that have already ended. */
const MAX_EARLY_CANCELS = 50;

type Timeouts = { readonly [K in keyof typeof DEFAULT_TIMEOUTS]: number };
type TimerName = "queue" | "firstToken" | "idle" | "max" | "keepAlive";

interface Job {
  readonly id: string;
  readonly body: EnqueueBody;
  readonly sink: EventSink;
  readonly timeouts: Timeouts;
  readonly enqueuedAt: number;
  readonly timers: Map<TimerName, () => void>;
  dispatchedAt?: number;
  firstDeltaAt?: number;
  /** What the model has written, for a chat: the hub stores it when the request ends. */
  readonly answer: { readonly content: string[]; readonly reasoning: string[] } | undefined;
  /** Set once the request was sent. */
  writtenBytes?: number;
  /** The connection the request was sent on. */
  connection?: string;
  finished: boolean;
}

export type Admission =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly rejection: HubRejection };

const reject = (
  status: number,
  code: InternalCode,
  message: string,
  retryAfterSec?: number,
): Admission => ({
  ok: false,
  status,
  rejection: {
    code,
    message,
    logged: false, // not accepted: the Worker logs it
    ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
  },
});

type ErrorEvent = Extract<HubEvent, { type: "error" }>;

const errorEvent = (code: InternalCode, message: string, retryable: boolean): ErrorEvent => ({
  type: "error",
  code,
  message,
  retryable,
});

/** The smaller of each requested limit and the default: a body can only shorten a limit. */
export function effectiveTimeouts(requested: EnqueueBody["timeouts"]): Timeouts {
  const pick = (key: keyof Timeouts) =>
    Math.min(DEFAULT_TIMEOUTS[key], requested?.[key] ?? Infinity);
  return {
    queueMs: pick("queueMs"),
    firstTokenMs: pick("firstTokenMs"),
    idleMs: pick("idleMs"),
    maxMs: pick("maxMs"),
  };
}

export class InferenceManager {
  private readonly queue = new PriorityQueue<Job>();
  private readonly running = new Map<string, Job>();
  private readonly limiter = new RateLimiter();
  /** Cancelled ids that were not queued or running: the cancel may overtake its request. */
  private readonly earlyCancels = new Set<string>();
  private readonly maxWaiting: number;

  constructor(private readonly deps: InferenceDeps) {
    this.maxWaiting = deps.maxWaiting ?? MAX_WAITING;
  }

  get stats(): { inFlight: number; waiting: number } {
    return { inFlight: this.running.size, waiting: this.queue.size };
  }

  /** The `/enqueue` checks, in PROTO §9 order. Records nothing. */
  admit(body: EnqueueBody, node: { paused: boolean }): Admission {
    if (this.running.has(body.requestId) || this.queue.get(body.requestId) !== undefined) {
      return reject(409, "PROTOCOL_ERROR", "duplicate requestId");
    }
    if (this.deps.currentConnection() === undefined) {
      return reject(503, "NODE_OFFLINE", "The node is offline");
    }
    if (node.paused) return reject(503, "NODE_PAUSED", "The node is paused");
    if (body.apiKeyId !== undefined && body.rpmLimit !== undefined) {
      const check = this.limiter.check(body.apiKeyId, body.rpmLimit, this.deps.now());
      if (!check.ok) {
        return reject(429, "RATE_LIMITED", "Rate limit exceeded", check.retryAfterSec);
      }
    }
    if (body.apiKeyId !== undefined && this.queue.waitingOf(body.apiKeyId) >= MAX_WAITING_PER_KEY) {
      const message = `This API key already has ${String(MAX_WAITING_PER_KEY)} requests waiting`;
      return reject(429, "KEY_QUEUE_FULL", message, QUEUE_FULL_RETRY_AFTER_SEC);
    }
    if (this.queue.size >= this.maxWaiting) {
      return reject(503, "QUEUE_FULL", "The queue is full", QUEUE_FULL_RETRY_AFTER_SEC);
    }
    return { ok: true };
  }

  /** Queues an admitted request; its events go to `sink` from now on. */
  accept(body: EnqueueBody, sink: EventSink): void {
    const now = this.deps.now();
    if (body.apiKeyId !== undefined && body.rpmLimit !== undefined) {
      this.limiter.record(body.apiKeyId, now);
    }
    const job: Job = {
      id: body.requestId,
      body,
      sink,
      timeouts: effectiveTimeouts(body.timeouts),
      enqueuedAt: now,
      timers: new Map(),
      answer: body.record?.chat === undefined ? undefined : { content: [], reasoning: [] },
      finished: false,
    };
    if (this.earlyCancels.delete(job.id)) {
      this.finish(job, undefined);
      return;
    }
    this.queue.push(body.priority, job, body.apiKeyId);
    this.setTimer(job, "queue", job.timeouts.queueMs, () => {
      this.finish(job, errorEvent("QUEUE_TIMEOUT", "Timed out waiting in the queue", true));
    });
    this.keepAlive(job);
    this.deps.log("info", "inference.accepted", {
      requestId: job.id,
      priority: body.priority,
      waiting: this.queue.size,
    });
    this.dispatch();
  }

  /** The client went away (stream cancelled, signal, or `/cancel`). Emits nothing. */
  clientCancelled(id: string): void {
    const job = this.running.get(id) ?? this.queue.get(id);
    if (job === undefined) {
      this.earlyCancels.add(id);
      const [oldest] = this.earlyCancels;
      if (this.earlyCancels.size > MAX_EARLY_CANCELS && oldest !== undefined) {
        this.earlyCancels.delete(oldest);
      }
      return;
    }
    if (job.finished) return;
    if (job.dispatchedAt !== undefined) this.sendCancel(job, "client_disconnected");
    this.deps.log("info", "inference.client_cancelled", {
      requestId: id,
      dispatched: job.dispatchedAt !== undefined,
    });
    this.finish(job, undefined);
  }

  /** A connector frame for an inference id. Frames for unknown ids are late frames: ignored. */
  onConnectorFrame(
    frame: Extract<
      ConnectorFrame,
      { type: "inference.delta" | "inference.done" | "inference.error" }
    >,
  ): void {
    const job = this.running.get(frame.id);
    if (job === undefined || job.finished) {
      this.deps.log("debug", "inference.late_frame", { requestId: frame.id, type: frame.type });
      return;
    }
    const now = this.deps.now();
    switch (frame.type) {
      case "inference.delta": {
        if (job.firstDeltaAt === undefined) {
          job.firstDeltaAt = now;
          this.clearTimer(job, "firstToken");
        }
        this.setTimer(job, "idle", job.timeouts.idleMs, () => {
          this.stop(job, "TIMEOUT_IDLE", "No tokens for too long", false);
        });
        const { content, reasoning } = frame.payload;
        const bytes = utf8Bytes((content ?? "") + (reasoning ?? "")).byteLength;
        job.writtenBytes = (job.writtenBytes ?? 0) + bytes;
        if (job.writtenBytes > ANSWER_MAX_BYTES) {
          this.stop(job, "PROTOCOL_ERROR", "The answer is too long", false);
          return;
        }
        if (content) job.answer?.content.push(content);
        if (reasoning) job.answer?.reasoning.push(reasoning);
        job.sink.event({ type: "delta", ...frame.payload });
        return;
      }
      case "inference.done": {
        const { timings } = frame.payload;
        const dispatchedAt = job.dispatchedAt ?? job.enqueuedAt;
        this.finish(job, {
          type: "done",
          finishReason: frame.payload.finishReason,
          usage: frame.payload.usage,
          timings: {
            queueMs: dispatchedAt - job.enqueuedAt,
            ...(job.firstDeltaAt === undefined ? {} : { ttftMs: job.firstDeltaAt - dispatchedAt }),
            totalMs: now - job.enqueuedAt,
            ...(timings.loadMs === undefined ? {} : { loadMs: timings.loadMs }),
            ...(timings.evalMs === undefined ? {} : { evalMs: timings.evalMs }),
          },
        });
        return;
      }
      case "inference.error": {
        const { code, message, retryable } = frame.payload;
        if (code === "MODEL_NOT_FOUND") this.deps.send({ type: "node.refresh", payload: {} });
        this.finish(job, errorEvent(code, message, retryable));
        return;
      }
    }
  }

  /** A connector became ready (after `hello`): queued requests may run now. */
  connectorReady(): void {
    this.dispatch();
  }

  /**
   * The owner paused the node: requests that have not started fail now. Running ones finish, and
   * `admit` refuses new ones from here on.
   */
  paused(): void {
    for (const job of this.queue.drain()) {
      this.finish(job, errorEvent("NODE_PAUSED", "The node is paused", true));
    }
  }

  /**
   * A connector socket closed. Requests sent on it fail with NODE_DISCONNECTED. Queued requests
   * fail too, unless a newer connector is taking over (`replaced`, PROTO §1): they wait for its
   * `hello`, still bounded by the queue timer.
   */
  connectionClosed(connection: string, replaced: boolean): void {
    // The waiting ones first: the end of a running one starts the next.
    if (!replaced) {
      for (const job of this.queue.drain()) this.finish(job, this.disconnected());
    }
    for (const job of [...this.running.values()]) {
      if (job.connection === connection) this.finish(job, this.disconnected());
    }
  }

  // ── Internals ─────────────────────────────────────────────────────────────────────────────

  /** Dequeue → first delta, if there was one. */
  private ttft(job: Job): number | undefined {
    if (job.firstDeltaAt === undefined || job.dispatchedAt === undefined) return undefined;
    return job.firstDeltaAt - job.dispatchedAt;
  }

  private disconnected(): ErrorEvent {
    return errorEvent("NODE_DISCONNECTED", "The node disconnected", true);
  }

  private dispatch(): void {
    while (this.running.size < this.deps.concurrency()) {
      const connection = this.deps.currentConnection();
      if (connection === undefined) return;
      const next = this.queue.peek();
      if (next === undefined || !this.fitsRunning(next)) return;
      this.queue.shift();
      this.start(next, connection);
    }
  }

  /**
   * Whether the PC can run it next to what it runs now. For another model or context length Ollama waits
   * until every answer has ended and loads again, while the first-token timer would already run. So the
   * hub waits instead, and only the queue's order counts: a request for another model gets its turn.
   */
  private fitsRunning({ body }: Job): boolean {
    return [...this.running.values()].every(
      (job) => job.body.model === body.model && job.body.options.numCtx === body.options.numCtx,
    );
  }

  private start(job: Job, connection: string): void {
    const now = this.deps.now();
    this.clearTimer(job, "queue");
    this.running.set(job.id, job);
    job.dispatchedAt = now;
    job.connection = connection;
    job.sink.event({ type: "start", requestId: job.id, queueMs: now - job.enqueuedAt });
    const { model, messages, options, keepAlive } = job.body;
    const sent = this.deps.send({
      type: "inference.request",
      id: job.id,
      payload: { model, messages, options, keepAlive },
    });
    if (!sent) {
      this.finish(job, this.disconnected());
      return;
    }
    job.writtenBytes = 0;
    this.setTimer(job, "firstToken", job.timeouts.firstTokenMs, () => {
      this.stop(job, "TIMEOUT_FIRST_TOKEN", "No first token in time", true);
    });
    this.setTimer(job, "max", job.timeouts.maxMs, () => {
      this.stop(job, "TIMEOUT_MAX_DURATION", "The request ran too long", false);
    });
    this.deps.log("info", "inference.dispatched", {
      requestId: job.id,
      queueMs: now - job.enqueuedAt,
    });
  }

  /** Ends a request that the hub does not let go on. */
  private stop(job: Job, code: InternalCode, message: string, retryable: boolean): void {
    this.sendCancel(job, "timeout");
    this.finish(job, errorEvent(code, message, retryable));
  }

  private sendCancel(job: Job, reason: "client_disconnected" | "timeout"): void {
    this.deps.send({ type: "inference.cancel", id: job.id, payload: { reason } });
  }

  /**
   * Ends a request exactly once: clears its timers, removes it, emits the terminal event (none
   * when the client is gone), closes the stream, then lets the next request run.
   */
  private finish(job: Job, terminal: RequestEnd["terminal"]): void {
    if (job.finished) return;
    job.finished = true;
    for (const cancel of job.timers.values()) cancel();
    job.timers.clear();
    this.running.delete(job.id);
    this.queue.remove(job.id);
    if (terminal !== undefined) job.sink.event(terminal);
    job.sink.close();
    const now = this.deps.now();
    const totalMs = now - job.enqueuedAt;
    this.deps.log("info", "inference.finished", {
      requestId: job.id,
      outcome:
        terminal === undefined
          ? "client_cancelled"
          : terminal.type === "error"
            ? terminal.code
            : terminal.finishReason,
      totalMs,
    });
    this.deps.ended({
      body: job.body,
      terminal,
      queueMs: (job.dispatchedAt ?? now) - job.enqueuedAt,
      ttftMs: this.ttft(job),
      totalMs,
      writtenBytes: job.writtenBytes,
      ...(job.answer === undefined
        ? {}
        : {
            answer: {
              content: job.answer.content.join(""),
              reasoning: job.answer.reasoning.join(""),
            },
          }),
    });
    this.dispatch();
  }

  private keepAlive(job: Job): void {
    if (job.sink.keepAlive === undefined) return;
    this.setTimer(job, "keepAlive", KEEP_ALIVE_MS, () => {
      job.sink.keepAlive?.();
      if (!job.finished) this.keepAlive(job);
    });
  }

  private setTimer(job: Job, name: TimerName, ms: number, fn: () => void): void {
    this.clearTimer(job, name);
    job.timers.set(name, this.deps.schedule(fn, ms));
  }

  private clearTimer(job: Job, name: TimerName): void {
    job.timers.get(name)?.();
    job.timers.delete(name);
  }
}
