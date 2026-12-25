import type { ConnectorFrameInput } from "@llm-hub/protocol";
import type { HubFrameOf } from "../dispatcher.js";
import { EngineError, type EngineAdapter } from "../engine/adapter.js";
import type { Logger } from "../log.js";
import { ProgressThrottle } from "./progress.js";
import { failedResult, tooMany, type OpResult } from "./result.js";
import { sourceProblem } from "./sources.js";

/** The operations that wait for each other. `model.unload_all` does not: a pause must work at once. */
export type OpFrame = HubFrameOf<"model.pull" | "model.delete" | "model.load" | "model.unload">;

/** More than the hub keeps open (10). A hub that sends more is broken, or not the owner's any more. */
export const MAX_WAITING_OPS = 20;

export interface OpQueueDeps {
  readonly engine: Pick<EngineAdapter, "pull" | "remove" | "load" | "unload">;
  /** False when the hub is gone. It has marked its operations as failed. */
  readonly send: (frame: ConnectorFrameInput) => boolean;
  /** Sends fresh inventory and metrics. Never rejects. */
  readonly report: () => Promise<void>;
  readonly log: Logger;
  /** Hosts to download from, besides the known ones (`Config.modelSources`). */
  readonly modelSources?: readonly string[];
  /** Test hook. */
  readonly progressIntervalMs?: number;
}

interface RunningOp {
  readonly frame: OpFrame;
  readonly controller: AbortController;
  /** Settles when the engine is done with it, before the result is sent. Never rejects. */
  readonly outcome: Promise<OpResult>;
}

/** An abort reason whose message is also the answer to the hub. */
class OpCancelled extends Error {
  override readonly name = "OpCancelled";
}
const DISCONNECTED = new OpCancelled("the connection to the hub was lost");

const cancelledResult = (message: string): OpResult => ({ ok: false, code: "CANCELLED", message });

/**
 * Runs the hub's model operations one at a time, in order (CONNECTOR_PROTOCOL.md §7). Each gets
 * exactly one `op.result`, sent after the new inventory, so "done" is never ahead of the model list.
 * After a disconnect nothing is answered.
 */
export class OpQueue {
  private waiting: OpFrame[] = [];
  private running: RunningOp | undefined;

  constructor(private readonly deps: OpQueueDeps) {}

  add(frame: OpFrame): void {
    if (this.waiting.length >= MAX_WAITING_OPS) {
      this.deps.log.warn({ opId: frame.id }, "too many model operations; refusing one");
      this.answer(frame, tooMany());
      return;
    }
    this.waiting.push(frame);
    this.next();
  }

  /** `op.cancel`. An operation that has ended, or that nobody knows, is ignored. */
  cancel(opId: string): void {
    const message = "cancelled";
    if (this.running?.frame.id === opId) this.running.controller.abort(new OpCancelled(message));
    this.dropWaiting((frame) => frame.id === opId, message);
  }

  /** Before everything is unloaded: no model may enter the memory afterwards. */
  async cancelLoads(): Promise<void> {
    const message = "the node was paused";
    this.dropWaiting((frame) => frame.type === "model.load", message);
    if (this.running?.frame.type !== "model.load") return;
    this.running.controller.abort(new OpCancelled(message));
    await this.running.outcome;
  }

  /** On disconnect. Ollama keeps the parts of a stopped download. */
  abortAll(): void {
    this.waiting = [];
    this.running?.controller.abort(DISCONNECTED);
  }

  private dropWaiting(matches: (frame: OpFrame) => boolean, message: string): void {
    const dropped = this.waiting.filter(matches);
    this.waiting = this.waiting.filter((frame) => !dropped.includes(frame));
    for (const frame of dropped) this.answer(frame, cancelledResult(message));
  }

  private next(): void {
    if (this.running !== undefined) return;
    const frame = this.waiting.shift();
    if (frame === undefined) return;
    const controller = new AbortController();
    const outcome = this.run(frame, controller.signal);
    this.running = { frame, controller, outcome };
    void this.finish(frame, controller.signal, outcome);
  }

  private async finish(
    frame: OpFrame,
    signal: AbortSignal,
    outcome: Promise<OpResult>,
  ): Promise<void> {
    const result = await outcome;
    if (signal.reason !== DISCONNECTED) await this.deps.report();
    // Asked again: the connection may also be lost during the report.
    if (signal.reason !== DISCONNECTED) this.answer(frame, result);
    this.running = undefined;
    this.next();
  }

  private async run(frame: OpFrame, signal: AbortSignal): Promise<OpResult> {
    const { log } = this.deps;
    const about = { opId: frame.id, op: frame.type, model: frame.payload.name };
    const startedAt = Date.now();
    log.info(about, "model operation started");
    try {
      await this.execute(frame, signal);
      log.info({ ...about, ms: Date.now() - startedAt }, "model operation done");
      return { ok: true };
    } catch (error) {
      if (signal.aborted) {
        const reason = signal.reason instanceof OpCancelled ? signal.reason.message : "cancelled";
        log.info({ ...about, reason }, "model operation stopped");
        return cancelledResult(reason);
      }
      log.warn(
        { ...about, err: error instanceof Error ? error.message : String(error) },
        "model operation failed",
      );
      return failedResult(error);
    }
  }

  private execute(frame: OpFrame, signal: AbortSignal): Promise<void> {
    const { engine } = this.deps;
    switch (frame.type) {
      case "model.pull":
        return this.pull(frame.id, frame.payload.name, signal);
      case "model.delete":
        return engine.remove(frame.payload.name, signal);
      case "model.load":
        return engine.load(frame.payload, signal);
      case "model.unload":
        return engine.unload(frame.payload.name, signal);
    }
  }

  private async pull(id: string, name: string, signal: AbortSignal): Promise<void> {
    const problem = sourceProblem(name, this.deps.modelSources ?? []);
    if (problem !== undefined) throw new EngineError("ENGINE_ERROR", problem, false);
    const throttle = new ProgressThrottle(({ status, ...sizes }) => {
      // The protocol wants 1–256 characters.
      const payload = { status: status.slice(0, 256) || "working", ...sizes };
      this.deps.send({ type: "op.progress", id, payload });
    }, this.deps.progressIntervalMs);
    try {
      await this.deps.engine.pull(name, signal, (progress) => {
        throttle.push(progress);
      });
    } finally {
      throttle.stop();
    }
  }

  private answer({ id }: OpFrame, payload: OpResult): void {
    this.deps.send({ type: "op.result", id, payload });
  }
}
