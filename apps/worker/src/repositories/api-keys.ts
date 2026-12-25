import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { apiKeys, keyUsageMonthly } from "../db/schema.js";
import { log } from "../log.js";
import type {
  ApiKeyAuthRecord,
  ApiKeyAuthStore,
  ApiKeyPatch,
  ApiKeyRecord,
  ApiKeyStore,
  KeyMonthUsage,
} from "../services/ports.js";

/** Every column except `secret_hmac`, which only `findForAuth` returns. */
const columns = {
  id: apiKeys.id,
  appId: apiKeys.appId,
  name: apiKeys.name,
  keyId: apiKeys.keyId,
  last4: apiKeys.last4,
  allowedModels: apiKeys.allowedModels,
  rpmLimit: apiKeys.rpmLimit,
  monthlyTokenQuota: apiKeys.monthlyTokenQuota,
  expiresAt: apiKeys.expiresAt,
  revokedAt: apiKeys.revokedAt,
  lastUsedAt: apiKeys.lastUsedAt,
  createdAt: apiKeys.createdAt,
};

const allowedModels = z.array(z.string()).nullable();

function toRecord(row: ApiKeyRecord): ApiKeyRecord {
  const parsed = allowedModels.safeParse(row.allowedModels);
  if (parsed.success) return row;
  // Fail closed: null would mean "every exposed model".
  log("error", "api_keys.bad_json", { id: row.id, column: "allowed_models" });
  return { ...row, allowedModels: [] };
}

/** API keys (DATA_MODEL `api_keys`): only an HMAC of the key is stored. */
export class ApiKeyRepository implements ApiKeyStore, ApiKeyAuthStore {
  constructor(private readonly db: Db) {}

  async listByApp(appId: string, month: string): Promise<(ApiKeyRecord & KeyMonthUsage)[]> {
    const rows = await this.db
      .select({
        key: columns,
        monthRequests: sql<number>`coalesce(${keyUsageMonthly.requests}, 0)`,
        monthTokens: sql<number>`coalesce(${keyUsageMonthly.tokens}, 0)`,
      })
      .from(apiKeys)
      .leftJoin(
        keyUsageMonthly,
        and(eq(keyUsageMonthly.apiKeyId, apiKeys.id), eq(keyUsageMonthly.month, month)),
      )
      .where(eq(apiKeys.appId, appId))
      .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
    return rows.map(({ key, ...usage }) => ({ ...toRecord(key), ...usage }));
  }

  async find(id: string): Promise<ApiKeyRecord | undefined> {
    const [row] = await this.db.select(columns).from(apiKeys).where(eq(apiKeys.id, id));
    return row === undefined ? undefined : toRecord(row);
  }

  /** For the `/v1` key check only: one query by the unique `key_id`. */
  async findForAuth(keyId: string): Promise<ApiKeyAuthRecord | undefined> {
    const [row] = await this.db
      .select({ key: columns, secretHmac: apiKeys.secretHmac })
      .from(apiKeys)
      .where(eq(apiKeys.keyId, keyId));
    return row === undefined ? undefined : { ...row, key: toRecord(row.key) };
  }

  async touchLastUsed(id: string, now: number, before: number): Promise<void> {
    await this.db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(
        and(eq(apiKeys.id, id), or(isNull(apiKeys.lastUsedAt), lte(apiKeys.lastUsedAt, before))),
      );
  }

  async create(key: ApiKeyRecord, secretHmac: string): Promise<void> {
    await this.db.insert(apiKeys).values({ ...key, secretHmac });
  }

  async update(id: string, patch: ApiKeyPatch): Promise<ApiKeyRecord | undefined> {
    // Named one by one, so nothing but the settings can be set; undefined ones are left out.
    const [row] = await this.db
      .update(apiKeys)
      .set({
        name: patch.name,
        allowedModels: patch.allowedModels,
        rpmLimit: patch.rpmLimit,
        monthlyTokenQuota: patch.monthlyTokenQuota,
        expiresAt: patch.expiresAt,
      })
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
      .returning(columns);
    return row === undefined ? undefined : toRecord(row);
  }

  async revoke(id: string, now: number): Promise<boolean> {
    const rows = await this.db
      .update(apiKeys)
      .set({ revokedAt: now })
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
      .returning({ id: apiKeys.id });
    return rows.length > 0;
  }
}
