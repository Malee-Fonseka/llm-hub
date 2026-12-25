import type { OpRecord, OpsBody } from "@llm-hub/protocol";
import { AppError } from "../errors.js";
import { KEEP_ALIVE } from "./inference.js";
import { modelNotFound, type ModelService } from "./models.js";
import type { AliasStore, AuditLog, Clock, HubClient, IdGen, ModelRecord } from "./ports.js";

// The owner's operations on the PC's models (API.md "Models & aliases"). The hub sends them to the
// PC and follows them; here is what may be started, and what it means for the `models` table.

/** An operation as `/api/ops` shows it: the error code is lower-case, like every API code. */
export interface OpView extends Omit<OpRecord, "error"> {
  readonly error?: { readonly code: string; readonly message: string };
}

/** `qwen3` is `qwen3:latest` in the engine's own list, so that is the name to follow. */
export function withTag(name: string): string {
  const tagged = name.slice(name.lastIndexOf("/") + 1).includes(":");
  return tagged ? name : `${name}:latest`;
}

function toView({ error, ...op }: OpRecord): OpView {
  if (error === undefined) return op;
  return { ...op, error: { code: error.code.toLowerCase(), message: error.message } };
}

const opNotFound = (): AppError =>
  new AppError({ code: "not_found", httpStatus: 404, message: "No such operation" });

const conflict = (message: string): AppError =>
  new AppError({ code: "conflict", httpStatus: 409, message });

export interface ModelOpsServiceDeps {
  readonly models: Pick<ModelService, "refresh">;
  readonly aliases: AliasStore;
  readonly hub: HubClient;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly ids: IdGen;
}

/** Each start answers with the operation's id; the hub refuses while the PC is offline. */
export class ModelOpsService {
  constructor(private readonly deps: ModelOpsServiceDeps) {}

  pull(name: string, ip: string): Promise<string> {
    return this.startAudited("pull", name, ip);
  }

  /** The table keeps the model's settings, for when it is downloaded again (DATA_MODEL). */
  async delete(name: string, ip: string): Promise<string> {
    const [, aliases] = await Promise.all([this.installed(name), this.deps.aliases.list()]);
    const users = aliases.filter((a) => a.modelName === name).map((a) => a.alias);
    if (users.length > 0) {
      throw new AppError({
        code: "conflict",
        httpStatus: 409,
        message: "An alias points to this model",
        details: { aliases: users },
      });
    }
    return this.startAudited("delete", name, ip);
  }

  /** With what `/v1` requests use: another context length would make the engine load it again. */
  async load(name: string): Promise<string> {
    const { contextLength: numCtx } = await this.installed(name);
    return this.deps.hub.startOp({ kind: "load", name, keepAlive: KEEP_ALIVE, numCtx });
  }

  async unload(name: string): Promise<string> {
    await this.installed(name);
    return this.deps.hub.startOp({ kind: "unload", name });
  }

  /** The last 24 hours, the newest first. */
  async list(): Promise<OpView[]> {
    return (await this.deps.hub.ops()).map(toView);
  }

  /** When a download or delete has succeeded, the `models` table is up to date as well. */
  async get(opId: string): Promise<OpView> {
    const op = await this.deps.hub.op(opId);
    if (op === undefined) throw opNotFound();
    if (op.status === "succeeded" && (op.kind === "pull" || op.kind === "delete")) {
      await this.deps.models.refresh();
    }
    return toView(op);
  }

  /** Asks the PC to stop; the operation then ends as `cancelled`, unless it was faster. */
  async cancel(opId: string): Promise<void> {
    if (!(await this.deps.hub.cancelOp(opId))) throw opNotFound();
  }

  /** The model, when the PC has it now (or had it when it was last online). */
  private async installed(name: string): Promise<ModelRecord> {
    const { rows } = await this.deps.models.refresh();
    const row = rows.find((r) => r.name === name);
    if (row === undefined) throw modelNotFound();
    if (!row.installed) throw conflict("The model is not on the PC");
    return row;
  }

  private async startAudited(
    kind: Exclude<OpsBody["kind"], "load">,
    name: string,
    ip: string,
  ): Promise<string> {
    const { hub, audit, clock, ids } = this.deps;
    const opId = await hub.startOp({ kind, name });
    await audit.write({
      action: `model.${kind}`,
      targetType: "model",
      targetId: name,
      details: { opId },
      ip,
      id: ids.newId(),
      at: clock.now(),
    });
    return opId;
  }
}
