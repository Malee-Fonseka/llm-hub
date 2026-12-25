import { AppError, storageUnavailable } from "../errors.js";
import { apiKeyId } from "../lib/api-key.js";
import { errorText, log } from "../log.js";
import type {
  ApiKeyAuthRecord,
  ApiKeyAuthStore,
  AuthenticatedKey,
  Clock,
  Crypto,
} from "./ports.js";

// API key verification for `/v1` (SECURITY §5). Every refusal is the same error; the reason is for
// the log only.

/** `last_used_at` is written at most this often per key. */
export const LAST_USED_THROTTLE_MS = 60_000;

export type RefusalReason =
  "missing" | "malformed" | "unknown" | "wrong_secret" | "revoked" | "expired";

export type KeyCheck =
  | { readonly ok: true; readonly key: AuthenticatedKey }
  /** `keyId` is the public id, when the key was well formed. */
  | { readonly ok: false; readonly reason: RefusalReason; readonly keyId?: string };

export const invalidApiKey = (): AppError =>
  new AppError({ code: "invalid_api_key", httpStatus: 401, message: "Invalid API key" });

/** Compared against when the key id is unknown, so that case does the same work. */
const NO_HMAC = "A".repeat(43);

export interface ApiKeyAuthDeps {
  readonly keys: ApiKeyAuthStore;
  readonly crypto: Crypto;
  readonly clock: Clock;
  /** API_KEY_PEPPER. */
  readonly pepper: string;
}

export class ApiKeyAuthenticator {
  constructor(private readonly deps: ApiKeyAuthDeps) {}

  /** `token` is the bearer token, if any. Throws `storage_unavailable` when D1 fails. */
  async check(token: string | undefined): Promise<KeyCheck> {
    if (token === undefined) return { ok: false, reason: "missing" };
    const keyId = apiKeyId(token);
    if (keyId === undefined) return { ok: false, reason: "malformed" };

    const found = await this.lookup(keyId);
    const hmac = await this.deps.crypto.hmacSha256(this.deps.pepper, token);
    const matches = this.deps.crypto.timingSafeEqual(hmac, found?.secretHmac ?? NO_HMAC);
    if (found === undefined) return { ok: false, reason: "unknown", keyId };
    if (!matches) return { ok: false, reason: "wrong_secret", keyId };

    const { key } = found;
    if (key.revokedAt !== null) return { ok: false, reason: "revoked", keyId };
    if (key.expiresAt !== null && key.expiresAt <= this.deps.clock.now()) {
      return { ok: false, reason: "expired", keyId };
    }
    return {
      ok: true,
      key: {
        apiKeyId: key.id,
        appId: key.appId,
        keyId,
        allowedModels: key.allowedModels,
        rpmLimit: key.rpmLimit,
        monthlyTokenQuota: key.monthlyTokenQuota,
        lastUsedAt: key.lastUsedAt,
      },
    };
  }

  /** Records the use, unless one was recorded within the last minute. Never throws. */
  async touch(key: AuthenticatedKey): Promise<void> {
    const now = this.deps.clock.now();
    const before = now - LAST_USED_THROTTLE_MS;
    if (key.lastUsedAt !== null && key.lastUsedAt > before) return;
    try {
      await this.deps.keys.touchLastUsed(key.apiKeyId, now, before);
    } catch (error) {
      log("warn", "apikey.touch_failed", { keyId: key.keyId, error: errorText(error) });
    }
  }

  private async lookup(keyId: string): Promise<ApiKeyAuthRecord | undefined> {
    try {
      return await this.deps.keys.findForAuth(keyId);
    } catch (error) {
      // An outage must not look like a bad key.
      log("error", "apikey.lookup_failed", { keyId, error: errorText(error) });
      throw storageUnavailable();
    }
  }
}
