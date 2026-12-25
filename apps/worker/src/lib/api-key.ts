import { toB64url } from "./encoding.js";

// API key format (SECURITY §5): `llmh_<keyId>_<secret>`. Pure: random bytes come from the caller,
// the HMAC is the Crypto port's. Task 3.4 reuses the parser.

/** Crockford base32: no I, L, O or U. 32 symbols, so `byte & 31` is unbiased. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const KEY_ID_LENGTH = 12;
export const KEY_SECRET_BYTES = 32;

// The secret may contain `_` and `-`; both parts have a fixed length, so the split is unambiguous.
const API_KEY_PATTERN = /^llmh_([0-9A-HJKMNP-TV-Z]{12})_[A-Za-z0-9_-]{43}$/;

export interface GeneratedApiKey {
  /** The full key. Shown to the owner once; never stored or logged. */
  readonly key: string;
  /** Public lookup id. */
  readonly keyId: string;
  /** For display. */
  readonly last4: string;
}

export function generateApiKey(randomBytes: (n: number) => Uint8Array): GeneratedApiKey {
  const keyId = Array.from(randomBytes(KEY_ID_LENGTH), (b) => CROCKFORD.charAt(b & 31)).join("");
  const key = `llmh_${keyId}_${toB64url(randomBytes(KEY_SECRET_BYTES))}`;
  return { key, keyId, last4: key.slice(-4) };
}

/** The public `keyId` of a well-formed key; undefined for anything else. */
export function apiKeyId(key: string): string | undefined {
  return API_KEY_PATTERN.exec(key)?.[1];
}
