import { AppError } from "../errors.js";
import { generateApiKey } from "../lib/api-key.js";
import { appNotFound, conflict } from "./apps.js";
import type {
  AliasStore,
  ApiKeyPatch,
  ApiKeyRecord,
  ApiKeySettings,
  ApiKeyStore,
  AppStore,
  AuditEvent,
  AuditLog,
  Clock,
  Crypto,
  IdGen,
  KeyMonthUsage,
  ModelStore,
} from "./ports.js";
import { usageMonth } from "./usage.js";

// API keys (SECURITY §5). The full key exists only in `create`'s return value.

export type KeyStatus = "active" | "expired" | "revoked";

export interface KeyView extends ApiKeyRecord {
  readonly status: KeyStatus;
}

/** A key in the list, with what it has used this month (UTC, like the quota). */
export type KeyListItem = KeyView & KeyMonthUsage;

const SETTINGS = ["name", "allowedModels", "rpmLimit", "monthlyTokenQuota", "expiresAt"] as const;

export function keyStatus(
  key: Pick<ApiKeyRecord, "revokedAt" | "expiresAt">,
  now: number,
): KeyStatus {
  if (key.revokedAt !== null) return "revoked";
  return key.expiresAt !== null && key.expiresAt <= now ? "expired" : "active";
}

const keyNotFound = (): AppError =>
  new AppError({ code: "not_found", httpStatus: 404, message: "No such API key" });

const keyRevoked = (): AppError => conflict("A revoked key cannot be changed");

const invalid = (field: string, message: string): AppError =>
  new AppError({
    code: "validation_failed",
    httpStatus: 400,
    message,
    details: { fields: [field] },
  });

export interface KeyServiceDeps {
  readonly apps: AppStore;
  readonly keys: ApiKeyStore;
  readonly models: ModelStore;
  readonly aliases: AliasStore;
  readonly audit: AuditLog;
  readonly crypto: Crypto;
  readonly clock: Clock;
  readonly ids: IdGen;
  /** API_KEY_PEPPER. */
  readonly pepper: string;
}

export class KeyService {
  constructor(private readonly deps: KeyServiceDeps) {}

  async listByApp(appId: string): Promise<KeyListItem[]> {
    const now = this.deps.clock.now();
    const [app, keys] = await Promise.all([
      this.deps.apps.find(appId, now),
      this.deps.keys.listByApp(appId, usageMonth(now)),
    ]);
    if (app === undefined) throw appNotFound();
    return keys.map((key) => this.view(key));
  }

  /** `key` is the plaintext: return it to the owner once, never store or log it. */
  async create(
    appId: string,
    settings: ApiKeySettings,
    ip: string,
  ): Promise<KeyView & { key: string }> {
    const now = this.deps.clock.now();
    const app = await this.deps.apps.find(appId, now);
    if (app === undefined) throw appNotFound();
    this.checkExpiry(settings.expiresAt);
    await this.checkAllowlist(settings.allowedModels, []);

    const { key, keyId, last4 } = generateApiKey((n) => this.deps.crypto.randomBytes(n));
    const record: ApiKeyRecord = {
      ...settings,
      id: this.deps.ids.newId(),
      appId,
      keyId,
      last4,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
    };
    const hmac = await this.deps.crypto.hmacSha256(this.deps.pepper, key);
    try {
      await this.deps.keys.create(record, hmac);
    } catch (error) {
      // The application may have been deleted since it was read above.
      if ((await this.deps.apps.find(appId, now)) === undefined) throw appNotFound();
      throw error;
    }
    await this.audit({
      action: "key.create",
      targetId: record.id,
      details: { appId, keyId },
      ip,
    });
    return { ...this.view(record), key };
  }

  async update(id: string, patch: ApiKeyPatch, ip: string): Promise<KeyView> {
    const current = await this.deps.keys.find(id);
    if (current === undefined) throw keyNotFound();
    if (current.revokedAt !== null) throw keyRevoked();
    const fields = SETTINGS.filter(
      (f) => patch[f] !== undefined && JSON.stringify(patch[f]) !== JSON.stringify(current[f]),
    );
    if (fields.length === 0) return this.view(current);
    if (fields.includes("expiresAt")) this.checkExpiry(patch.expiresAt ?? null);
    if (fields.includes("allowedModels")) {
      await this.checkAllowlist(patch.allowedModels ?? null, current.allowedModels ?? []);
    }
    const updated = await this.deps.keys.update(id, patch);
    if (updated === undefined) throw keyRevoked();
    await this.audit({
      action: "key.update",
      targetId: id,
      details: { keyId: current.keyId, fields: fields.join(",") },
      ip,
    });
    return this.view(updated);
  }

  /** Idempotent. Requests already running finish. */
  async revoke(id: string, ip: string): Promise<KeyView> {
    const current = await this.deps.keys.find(id);
    if (current === undefined) throw keyNotFound();
    if (current.revokedAt !== null) return this.view(current);
    const now = this.deps.clock.now();
    if (await this.deps.keys.revoke(id, now)) {
      await this.audit({
        action: "key.revoke",
        targetId: id,
        details: { keyId: current.keyId },
        ip,
      });
    }
    return this.view({ ...current, revokedAt: now });
  }

  private view<K extends ApiKeyRecord>(key: K): K & KeyView {
    return { ...key, status: keyStatus(key, this.deps.clock.now()) };
  }

  private checkExpiry(expiresAt: number | null): void {
    if (expiresAt !== null && expiresAt <= this.deps.clock.now()) {
      throw invalid("expiresAt", "The expiry must be in the future; revoke the key to end it now");
    }
  }

  /**
   * Every entry must be a known model or alias. Entries the key already has stay valid, so a
   * since-deleted alias does not block an unrelated edit of the list.
   */
  private async checkAllowlist(
    names: readonly string[] | null,
    existing: readonly string[],
  ): Promise<void> {
    if (names === null) return;
    const [models, aliases] = await Promise.all([
      this.deps.models.list(),
      this.deps.aliases.list(),
    ]);
    const known = new Set([
      ...existing,
      ...models.map((m) => m.name),
      ...aliases.map((a) => a.alias),
    ]);
    if (!names.every((name) => known.has(name))) {
      throw invalid("allowedModels", "Every entry must be a known model or alias");
    }
  }

  private audit(event: AuditEvent): Promise<void> {
    return this.deps.audit.write({
      targetType: "api_key",
      ...event,
      id: this.deps.ids.newId(),
      at: this.deps.clock.now(),
    });
  }
}
