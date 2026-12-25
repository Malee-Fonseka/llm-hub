import type { HubState } from "@llm-hub/protocol";
import { AppError } from "../errors.js";
import { currentMetrics } from "./node.js";
import type {
  AliasRecord,
  AliasStore,
  AuditEvent,
  AuditLog,
  Clock,
  HubClient,
  IdGen,
  ModelMetadata,
  ModelRecord,
  ModelSettings,
  ModelStore,
  SyncPlan,
} from "./ports.js";

// Models and aliases (DATA_MODEL "Models", ARCHITECTURE §4 "Inventory sync"). The PC's inventory
// decides what is installed and each model's engine metadata; the owner decides everything else.

/** Same rule as DATA_MODEL `model_aliases.alias`. With dots, for names like `gpt-4.1-mini`. */
export const ALIAS_PATTERN = /^[a-z0-9][a-z0-9.-]{1,47}$/;

/** `last_seen_at` alone is refreshed at most this often, so opening the page rarely writes. */
export const LAST_SEEN_REFRESH_MS = 60 * 60 * 1000;

type Inventory = NonNullable<HubState["inventory"]>;

export interface ModelView extends ModelRecord {
  /** In the engine's memory, as of the last metrics frame (every 30 s); false when offline. */
  readonly loaded: boolean;
  readonly vramMb: number | null;
  /** The most the model can use, as the PC reports it; null when unknown. */
  readonly maxContextLength: number | null;
}

const sameList = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

function sameMetadata(row: ModelRecord, m: ModelMetadata): boolean {
  return (
    row.family === m.family &&
    row.parameterSize === m.parameterSize &&
    row.quantization === m.quantization &&
    row.sizeBytes === m.sizeBytes &&
    sameList(row.capabilities, m.capabilities)
  );
}

/**
 * Compares the table with the PC's inventory. `seenAt` is the current time when the node is online
 * and null when the inventory is only the hub's last known one, which is not a new sighting.
 */
export function planSync(
  rows: readonly ModelRecord[],
  inventory: Inventory,
  seenAt: number | null,
): SyncPlan {
  const byName = new Map(rows.map((row) => [row.name, row]));
  const upsert: ModelMetadata[] = [];
  const seen: string[] = [];
  const present = new Set<string>();
  for (const m of inventory.models) {
    if (present.has(m.name)) continue;
    present.add(m.name);
    const row = byName.get(m.name);
    const metadata: ModelMetadata = {
      name: m.name,
      family: m.family ?? null,
      parameterSize: m.parameterSize ?? null,
      quantization: m.quantization ?? null,
      sizeBytes: m.sizeBytes,
      capabilities: m.capabilities ?? null,
    };
    if (row?.installed !== true || !sameMetadata(row, metadata)) upsert.push(metadata);
    else if (seenAt !== null && seenAt - (row.lastSeenAt ?? 0) >= LAST_SEEN_REFRESH_MS) {
      seen.push(m.name);
    }
  }
  const missing = rows.filter((r) => r.installed && !present.has(r.name)).map((r) => r.name);
  return { upsert, missing, seen };
}

/** Loaded models by name. */
const loadedNow = (state: HubState): Map<string, number> =>
  new Map(currentMetrics(state)?.loaded.map((m) => [m.name, m.vramMb]));

export const modelNotFound = (): AppError =>
  new AppError({ code: "not_found", httpStatus: 404, message: "No such model" });

const invalidSetting = (field: string, message: string): AppError =>
  new AppError({
    code: "validation_failed",
    httpStatus: 400,
    message,
    details: { fields: [field] },
  });

/** The same for equal values, whatever the order of an object's keys. */
const comparable = (value: unknown): string =>
  JSON.stringify(
    typeof value === "object" && value !== null
      ? Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      : value,
  );

/** The settings that differ from the stored ones. */
function changedSettings(current: ModelRecord, wanted: ModelSettings): ModelSettings {
  return Object.fromEntries(
    Object.entries(wanted).filter(
      ([key, value]) =>
        value !== undefined &&
        comparable(value) !== comparable(current[key as keyof ModelSettings]),
    ),
  );
}

/** What the audit log says about a change. A system prompt is the owner's text: never its content. */
function auditedSettings(changes: ModelSettings): NonNullable<AuditEvent["details"]> {
  const { systemPrompt, defaultParams, exposed, displayName, contextLength, maxOutputTokens } =
    changes;
  return {
    ...(exposed === undefined ? {} : { exposed }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(contextLength === undefined ? {} : { contextLength }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(defaultParams === undefined ? {} : { defaultParams: JSON.stringify(defaultParams) }),
    ...(systemPrompt === undefined
      ? {}
      : { systemPrompt: systemPrompt === null ? "cleared" : "changed" }),
  };
}

export interface ModelServiceDeps {
  readonly models: ModelStore;
  readonly aliases: AliasStore;
  readonly hub: HubClient;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly ids: IdGen;
}

export class ModelService {
  constructor(private readonly deps: ModelServiceDeps) {}

  /** Syncs with the hub's inventory, then returns the models with their live state. */
  async list(): Promise<{ online: boolean; items: ModelView[] }> {
    const { state, rows } = await this.refresh();
    const loaded = loadedNow(state);
    const limits = new Map(state.inventory?.models.map((m) => [m.name, m.contextLength]));
    return {
      online: state.online,
      items: rows.map((row) => ({
        ...row,
        loaded: loaded.has(row.name),
        vramMb: loaded.get(row.name) ?? null,
        maxContextLength: limits.get(row.name) ?? null,
      })),
    };
  }

  /** Brings the table up to date with the PC's inventory. */
  async refresh(): Promise<{ state: HubState; rows: readonly ModelRecord[] }> {
    const [state, before] = await Promise.all([this.deps.hub.state(), this.deps.models.list()]);
    return { state, rows: await this.sync(state, before) };
  }

  /** Writes only what changed; returns the rows as they are afterwards. */
  private async sync(
    state: HubState,
    rows: readonly ModelRecord[],
  ): Promise<readonly ModelRecord[]> {
    // Never connected: the PC's models are unknown, which is not the same as none.
    if (state.inventory === null) return rows;
    const now = this.deps.clock.now();
    const seenAt = state.online ? now : null;
    const plan = planSync(rows, state.inventory, seenAt);
    if (plan.upsert.length + plan.missing.length + plan.seen.length === 0) return rows;
    await this.deps.models.applySync(plan, now, seenAt);
    return this.deps.models.list();
  }

  /** Writes and audits only what is different. */
  async update(name: string, wanted: ModelSettings, ip: string): Promise<ModelRecord> {
    const current = await this.deps.models.find(name);
    if (current === undefined) throw modelNotFound();
    const changes = changedSettings(current, wanted);
    if (Object.keys(changes).length === 0) return current;
    await this.checkSettings(current, changes);
    const updated = await this.deps.models.update(name, changes, this.deps.clock.now());
    if (updated === undefined) throw modelNotFound();
    await this.audit({
      action: "model.update",
      targetType: "model",
      targetId: name,
      details: auditedSettings(changes),
      ip,
    });
    return updated;
  }

  /** The rules that depend on the model or on another setting; the route checks the rest. */
  private async checkSettings(current: ModelRecord, changes: ModelSettings): Promise<void> {
    const contextLength = changes.contextLength ?? current.contextLength;
    const maxOutputTokens = changes.maxOutputTokens ?? current.maxOutputTokens;
    if (
      (changes.contextLength !== undefined || changes.maxOutputTokens !== undefined) &&
      maxOutputTokens > contextLength
    ) {
      throw invalidSetting(
        changes.maxOutputTokens === undefined ? "contextLength" : "maxOutputTokens",
        "The maximum output cannot be longer than the context",
      );
    }
    if (
      changes.defaultParams?.think === true &&
      current.capabilities?.includes("thinking") === false
    ) {
      throw invalidSetting("defaultParams.think", "This model cannot think");
    }
    if (changes.contextLength === undefined) return;
    // The model's own limit is only in the inventory; the hub keeps the last one while offline.
    const { inventory } = await this.deps.hub.state();
    const limit = inventory?.models.find((m) => m.name === current.name)?.contextLength;
    if (limit !== undefined && contextLength > limit) {
      throw invalidSetting(
        "contextLength",
        `This model's context is at most ${String(limit)} tokens`,
      );
    }
  }

  listAliases(): Promise<AliasRecord[]> {
    return this.deps.aliases.list();
  }

  /** Creates or retargets. The target may be hidden: it is then not served until exposed. */
  async setAlias(alias: string, modelName: string, ip: string): Promise<AliasRecord> {
    const [collision, target] = await Promise.all([
      this.deps.models.find(alias),
      this.deps.models.find(modelName),
    ]);
    if (collision !== undefined) {
      throw new AppError({
        code: "conflict",
        httpStatus: 409,
        message: "A model already has this name",
      });
    }
    if (target === undefined) {
      throw new AppError({
        code: "validation_failed",
        httpStatus: 400,
        message: "The target model does not exist",
        details: { fields: ["modelName"] },
      });
    }
    const record: AliasRecord = { alias, modelName, updatedAt: this.deps.clock.now() };
    await this.deps.aliases.set(record);
    await this.audit({
      action: "alias.set",
      targetType: "alias",
      targetId: alias,
      details: { model: modelName },
      ip,
    });
    return record;
  }

  async deleteAlias(alias: string, ip: string): Promise<void> {
    if (!(await this.deps.aliases.delete(alias))) {
      throw new AppError({ code: "not_found", httpStatus: 404, message: "No such alias" });
    }
    await this.audit({ action: "alias.delete", targetType: "alias", targetId: alias, ip });
  }

  private audit(event: AuditEvent): Promise<void> {
    return this.deps.audit.write({
      ...event,
      id: this.deps.ids.newId(),
      at: this.deps.clock.now(),
    });
  }
}
