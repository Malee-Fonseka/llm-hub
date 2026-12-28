import type {
  ConnectorFrame,
  HubFrameInput,
  HubRejection,
  InternalCode,
  OpRecord,
  OpsBody,
} from "@llm-hub/protocol";
import type { log } from "../log.js";
import type { HubStorage } from "./platform.js";
import { MAX_OPEN_OPS, OP_KEEP_MS, QUEUE_FULL_RETRY_AFTER_SEC } from "./config.js";

type OpProgress = NonNullable<OpRecord["progress"]>;
type OpResult = Extract<ConnectorFrame, { type: "op.result" }>["payload"];

/** What is stored as `op:<opId>`. Progress is only in memory: it changes twice a second. */
interface StoredOp extends Omit<OpRecord, "progress"> {
  /** The connection it was sent on. The connector drops its operations when that one closes. */
  readonly connectionId: string;
}

export interface OpTrackerDeps {
  readonly storage: Pick<HubStorage, "get" | "put" | "delete" | "list">;
  /** False when there is no connector to send to. */
  readonly send: (frame: HubFrameInput) => boolean;
  /** Undefined means offline. */
  readonly currentConnection: () => string | undefined;
  /** Asks for a `cleanup` at this time, unless an earlier one is planned. */
  readonly planCleanup: (at: number) => Promise<void>;
  readonly now: () => number;
  readonly newId: () => string;
  readonly log: typeof log;
}

export type StartedOp =
  | { readonly ok: true; readonly opId: string }
  | { readonly ok: false; readonly rejection: HubRejection };

const PREFIX = "op:";
const keyOf = (opId: string): string => `${PREFIX}${opId}`;

const refused = (code: InternalCode, message: string, retryAfterSec?: number): StartedOp => ({
  ok: false,
  rejection: {
    code,
    message,
    logged: false,
    ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
  },
});

function frameFor(opId: string, body: OpsBody): HubFrameInput {
  if (body.kind === "load") {
    const { name, keepAlive, numCtx } = body;
    return { type: "model.load", id: opId, payload: { name, keepAlive, numCtx } };
  }
  return { type: `model.${body.kind}`, id: opId, payload: { name: body.name } };
}

/**
 * The owner's model operations (CONNECTOR_PROTOCOL.md §9): pull, delete, load and unload. The
 * connector runs them one at a time; this keeps what became of each for 24 hours. The unload of a
 * pause is not one of them.
 */
export class OpTracker {
  /** Lost when the hub is evicted; the next `op.progress` brings it back. */
  private readonly progress = new Map<string, OpProgress>();

  constructor(private readonly deps: OpTrackerDeps) {}

  /** `POST /ops`. Asking again for what is already the model's newest operation gives its id. */
  async start(body: OpsBody, { paused }: { paused: boolean }): Promise<StartedOp> {
    const { deps } = this;
    const connectionId = deps.currentConnection();
    if (connectionId === undefined) return refused("NODE_OFFLINE", "The PC is offline");
    if (body.kind === "load" && paused) return refused("NODE_PAUSED", "The PC is paused");

    const open = (await this.list()).filter((op) => op.status === "running");
    const newest = open.find((op) => op.target === body.name);
    if (newest?.kind === body.kind) return { ok: true, opId: newest.opId };
    if (open.length >= MAX_OPEN_OPS) {
      const message = "Too many model operations are waiting";
      return refused("QUEUE_FULL", message, QUEUE_FULL_RETRY_AFTER_SEC);
    }

    const opId = deps.newId();
    const op: StoredOp = {
      opId,
      kind: body.kind,
      target: body.name,
      status: "running",
      startedAt: deps.now(),
      connectionId,
    };
    await deps.storage.put(keyOf(opId), op);
    if (!deps.send(frameFor(opId, body))) {
      await deps.storage.delete(keyOf(opId));
      return refused("NODE_OFFLINE", "The PC is offline");
    }
    deps.log("info", "op.started", { opId, kind: op.kind, model: op.target });
    return { ok: true, opId };
  }

  /** `POST /ops/:opId/cancel`. False for an unknown operation; an ended one stays as it is. */
  async cancel(opId: string): Promise<boolean> {
    const op = await this.get(opId);
    if (op === undefined) return false;
    if (op.status === "running") this.deps.send({ type: "op.cancel", id: opId, payload: {} });
    return true;
  }

  async get(opId: string): Promise<OpRecord | undefined> {
    const op = await this.deps.storage.get<StoredOp>(keyOf(opId));
    return op === undefined ? undefined : this.view(op);
  }

  /** The newest first: the ids are UUIDv7. */
  async list(): Promise<OpRecord[]> {
    const stored = await this.deps.storage.list<StoredOp>({ prefix: PREFIX, reverse: true });
    const ops: OpRecord[] = [];
    for (const op of stored.values()) ops.push(await this.view(op));
    return ops;
  }

  /** `op.progress`. */
  async onProgress(opId: string, progress: OpProgress): Promise<void> {
    if (!this.progress.has(opId)) {
      const op = await this.deps.storage.get<StoredOp>(keyOf(opId));
      if (op?.status !== "running") return;
    }
    this.progress.set(opId, progress);
  }

  /** `op.result`. Only the first end of an operation counts. */
  async onResult(opId: string, result: OpResult): Promise<void> {
    const op = await this.deps.storage.get<StoredOp>(keyOf(opId));
    if (op?.status !== "running") {
      this.deps.log("debug", "hub.late_op_result", { opId });
      return;
    }
    await this.end(op, result);
  }

  /** The connector dropped the operations of this connection and will not answer them. */
  connectionClosed(connectionId: string): Promise<void> {
    return this.failRunning((op) => op.connectionId === connectionId);
  }

  /** After a `hello`: also fails what is left of a connection whose close never arrived. */
  connectionReady(connectionId: string): Promise<void> {
    return this.failRunning((op) => op.connectionId !== connectionId);
  }

  /** Deletes what ended more than 24 hours ago, and plans the next time. */
  async cleanup(): Promise<void> {
    const { storage, now, planCleanup } = this.deps;
    const ended = [...(await storage.list<StoredOp>({ prefix: PREFIX })).values()].flatMap((op) =>
      op.finishedAt === undefined ? [] : [{ opId: op.opId, until: op.finishedAt + OP_KEEP_MS }],
    );
    const at = now();
    for (const { opId, until } of ended) if (until <= at) await storage.delete(keyOf(opId));
    const left = ended.filter(({ until }) => until > at).map(({ until }) => until);
    if (left.length > 0) await planCleanup(Math.min(...left));
  }

  /** The record for the Worker. A running one whose connection is gone has failed. */
  private async view(op: StoredOp): Promise<OpRecord> {
    const current =
      op.status === "running" && op.connectionId !== this.deps.currentConnection()
        ? await this.lost(op)
        : op;
    const { opId, kind, target, status, error, startedAt, finishedAt } = current;
    const progress = status === "running" ? this.progress.get(opId) : undefined;
    return {
      opId,
      kind,
      target,
      status,
      startedAt,
      ...(progress === undefined ? {} : { progress }),
      ...(error === undefined ? {} : { error }),
      ...(finishedAt === undefined ? {} : { finishedAt }),
    };
  }

  private async failRunning(matches: (op: StoredOp) => boolean): Promise<void> {
    const stored = await this.deps.storage.list<StoredOp>({ prefix: PREFIX });
    for (const op of stored.values()) {
      if (op.status === "running" && matches(op)) await this.lost(op);
    }
  }

  private lost(op: StoredOp): Promise<StoredOp> {
    const message = "The connection to the PC was lost";
    return this.end(op, { ok: false, code: "NODE_DISCONNECTED", message });
  }

  private async end(op: StoredOp, result: OpResult): Promise<StoredOp> {
    const { storage, now, planCleanup, log } = this.deps;
    const finishedAt = now();
    const ended: StoredOp = result.ok
      ? { ...op, status: "succeeded", finishedAt }
      : {
          ...op,
          status: "failed",
          finishedAt,
          error: { code: result.code, message: result.message },
        };
    await storage.put(keyOf(op.opId), ended);
    this.progress.delete(op.opId);
    await planCleanup(finishedAt + OP_KEEP_MS);
    log(result.ok ? "info" : "warn", "op.ended", {
      opId: op.opId,
      kind: op.kind,
      model: op.target,
      ms: finishedAt - op.startedAt,
      ...(result.ok ? {} : { code: result.code, error: result.message.slice(0, 200) }),
    });
    return ended;
  }
}
