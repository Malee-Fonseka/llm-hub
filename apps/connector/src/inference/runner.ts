import type { ConnectorFrameInput } from "@llm-hub/protocol";
import type { HubFrameOf } from "../dispatcher.js";
import { EngineError, type EngineAdapter, type EngineChatRequest } from "../engine/adapter.js";
import type { RequestEnd } from "../history/store.js";
import type { Logger } from "../log.js";
import { COALESCE_WINDOW_MS, DeltaCoalescer } from "./coalescer.js";

/** More than the hub ever sends (`CONCURRENCY_MAX`): many more would only fill the memory of the PC. */
export const MAX_REQUESTS = 16;

export interface InferenceRunnerDeps {
  readonly engine: EngineAdapter;
  /** `HubClient.send`: false when the frame could not be sent (socket gone). */
  readonly send: (frame: ConnectorFrameInput) => boolean;
  readonly log: Logger;
  /** Called once for every request that was started, whatever its end. Must not throw. */
  readonly onEnd?: (end: RequestEnd) => void;
  readonly coalesceMs?: number;
  readonly now?: () => number;
}

export interface RunningRequest {
  readonly model: string;
  readonly startedAt: number;
  readonly firstTokenAt: number | null;
  /** Ollama counts the tokens only at the end: about one piece per token. */
  readonly pieces: number;
}

/** What `drop` cannot know by itself. */
type End = Pick<RequestEnd, "outcome"> & Partial<RequestEnd>;

interface Job {
  readonly model: string;
  readonly controller: AbortController;
  readonly startedAt: number;
  firstTokenAt?: number;
  /** Parts of the answer so far, about one per token. */
  pieces: number;
  /** Set once the terminal frame was sent, or the job was dropped. Nothing is sent after that. */
  finished: boolean;
}

function endOf(
  frame: Extract<ConnectorFrameInput, { type: "inference.done" | "inference.error" }>,
): End {
  if (frame.type === "inference.error") return { outcome: frame.payload.code };
  const { finishReason: outcome, usage, timings } = frame.payload;
  // The zeros of a cancelled request mean "unknown".
  if (outcome === "cancelled") return { outcome };
  return { outcome, ...usage, loadMs: timings.loadMs ?? null };
}

/**
 * Runs `inference.request`s against the engine (CONNECTOR_PROTOCOL.md §6). Every request ends with
 * exactly one `inference.done` or `inference.error`, except when the socket is gone.
 */
export class InferenceRunner {
  private readonly jobs = new Map<string, Job>();
  private readonly now: () => number;

  constructor(private readonly deps: InferenceRunnerDeps) {
    this.now = deps.now ?? Date.now;
  }

  get activeCount(): number {
    return this.jobs.size;
  }

  /** What runs right now, oldest first. */
  get running(): RunningRequest[] {
    return [...this.jobs.values()].map(({ model, startedAt, firstTokenAt, pieces }) => ({
      model,
      startedAt,
      firstTokenAt: firstTokenAt ?? null,
      pieces,
    }));
  }

  handleRequest(frame: HubFrameOf<"inference.request">): void {
    const { id, payload } = frame;
    if (this.jobs.has(id)) {
      // Answering would end the original request at the hub; the hub never reuses ids.
      this.deps.log.warn({ requestId: id }, "duplicate inference.request ignored");
      return;
    }
    if (this.jobs.size >= MAX_REQUESTS) {
      this.deps.log.warn({ requestId: id }, "too many requests at once; refusing one");
      const message = "Too many requests at once";
      this.deps.send({
        type: "inference.error",
        id,
        payload: { code: "QUEUE_FULL", message, retryable: true },
      });
      return;
    }
    const job: Job = {
      model: payload.model,
      controller: new AbortController(),
      startedAt: this.now(),
      pieces: 0,
      finished: false,
    };
    this.jobs.set(id, job);
    this.deps.log.info({ requestId: id, model: payload.model }, "inference started");
    void this.run(id, payload, job);
  }

  handleCancel(frame: HubFrameOf<"inference.cancel">): void {
    const job = this.jobs.get(frame.id);
    if (job === undefined) {
      this.deps.log.debug({ requestId: frame.id }, "cancel for an unknown request ignored");
      return;
    }
    this.deps.log.info(
      { requestId: frame.id, reason: frame.payload.reason },
      "inference cancelled",
    );
    job.controller.abort();
    // Ollama reports token counts only at the end, so a cancelled request reports zeros.
    this.finish(frame.id, job, {
      type: "inference.done",
      id: frame.id,
      payload: {
        finishReason: "cancelled",
        usage: { promptTokens: 0, completionTokens: 0 },
        timings: { totalMs: Math.max(0, this.now() - job.startedAt) },
      },
    });
  }

  /** The socket closed: abort everything and send nothing (the hub has failed these requests). */
  abortAll(): void {
    for (const [id, job] of this.jobs) {
      this.drop(id, job, { outcome: "disconnected" });
      this.deps.log.info({ requestId: id }, "inference aborted: hub disconnected");
    }
  }

  private async run(id: string, request: EngineChatRequest, job: Job): Promise<void> {
    const { log } = this.deps;
    const coalescer = new DeltaCoalescer((delta) => {
      this.sendDelta(id, job, delta);
    }, this.deps.coalesceMs ?? COALESCE_WINDOW_MS);
    try {
      for await (const chunk of this.deps.engine.chat(request, job.controller.signal)) {
        if (job.finished) break;
        if (chunk.type === "delta") {
          job.firstTokenAt ??= this.now();
          job.pieces += 1;
          coalescer.push(chunk);
          continue;
        }
        coalescer.flush();
        log.info(
          {
            requestId: id,
            finishReason: chunk.finishReason,
            promptTokens: chunk.usage.promptTokens,
            completionTokens: chunk.usage.completionTokens,
            totalMs: chunk.timings.totalMs,
          },
          "inference done",
        );
        this.finish(id, job, { type: "inference.done", id, payload: chunk });
      }
      if (!job.finished) {
        throw new EngineError("ENGINE_ERROR", "engine stream ended without a final chunk", false);
      }
    } catch (error) {
      // After a cancel or a disconnect the abort error is expected; the job is already finished.
      if (job.finished) return;
      const engineError =
        error instanceof EngineError
          ? error
          : new EngineError("ENGINE_ERROR", "connector error while running the request", false);
      if (!(error instanceof EngineError)) {
        log.error(
          { requestId: id, err: error instanceof Error ? error.message : String(error) },
          "unexpected inference failure",
        );
      }
      log.warn({ requestId: id, code: engineError.code }, "inference failed");
      this.finish(id, job, {
        type: "inference.error",
        id,
        payload: {
          code: engineError.code,
          message: engineError.message,
          retryable: engineError.retryable,
        },
      });
    } finally {
      coalescer.discard();
    }
  }

  private sendDelta(id: string, job: Job, delta: { content?: string; reasoning?: string }): void {
    if (job.finished) return;
    if (this.deps.send({ type: "inference.delta", id, payload: delta })) return;
    this.deps.log.warn({ requestId: id }, "could not send delta; aborting the request");
    this.drop(id, job, { outcome: "disconnected" });
  }

  private finish(
    id: string,
    job: Job,
    frame: Extract<ConnectorFrameInput, { type: "inference.done" | "inference.error" }>,
  ): void {
    if (job.finished) return;
    this.drop(id, job, endOf(frame));
    if (!this.deps.send(frame)) {
      this.deps.log.warn({ requestId: id, type: frame.type }, "could not send the final frame");
    }
  }

  private drop(id: string, job: Job, end: End): void {
    job.finished = true;
    this.jobs.delete(id);
    job.controller.abort();
    this.deps.onEnd?.({
      model: job.model,
      promptTokens: null,
      completionTokens: null,
      firstTokenMs:
        job.firstTokenAt === undefined ? null : Math.max(0, job.firstTokenAt - job.startedAt),
      totalMs: Math.max(0, this.now() - job.startedAt),
      loadMs: null,
      ...end,
    });
  }
}
