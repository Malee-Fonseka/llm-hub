import { timingSafeEqual } from "./compare.js";
import { fromB64url, toB64url, utf8Bytes, type Bytes } from "./encoding.js";

// Admin password hashes (SECURITY §2, ADR-009): PBKDF2-SHA256 through WebCrypto, stored as
// `pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>`. Shared with scripts/admin-create.ts.

/** Spike B (ADR-009 addendum): the highest count that keeps a login within ~7 ms CPU. */
export const PBKDF2_ITERATIONS = 15_000;
/** The deployed Workers runtime refuses more; local `wrangler dev` and Node do not. */
export const PBKDF2_MAX_ITERATIONS = 100_000;
export const SALT_BYTES = 16;
export const HASH_BYTES = 32;
const PREFIX = "pbkdf2-sha256";

export interface PasswordHash {
  readonly iterations: number;
  readonly salt: Bytes;
  readonly hash: Bytes;
}

/** PBKDF2-HMAC-SHA256 of `length` bytes. */
export async function pbkdf2Sha256(
  password: string,
  salt: Bytes,
  iterations: number,
  length: number,
): Promise<Bytes> {
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > PBKDF2_MAX_ITERATIONS) {
    throw new Error(`PBKDF2 iterations must be 1..${String(PBKDF2_MAX_ITERATIONS)}`);
  }
  const key = await crypto.subtle.importKey("raw", utf8Bytes(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** Parses a stored hash string. Throws on anything malformed: it can only come from a bug. */
export function parsePasswordHash(stored: string): PasswordHash {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== PREFIX) throw new Error("unknown password hash format");
  const [, iter = "", salt = "", hash = ""] = parts;
  if (!/^[1-9][0-9]{0,9}$/.test(iter)) throw new Error("bad password hash iterations");
  const iterations = Number(iter);
  if (iterations > PBKDF2_MAX_ITERATIONS) throw new Error("password hash iterations over the cap");
  const parsed = { iterations, salt: fromB64url(salt), hash: fromB64url(hash) };
  if (parsed.salt.length !== SALT_BYTES) throw new Error("bad password hash salt length");
  if (parsed.hash.length !== HASH_BYTES) throw new Error("bad password hash length");
  return parsed;
}

export function formatPasswordHash({ iterations, salt, hash }: PasswordHash): string {
  return `${PREFIX}$${String(iterations)}$${toB64url(salt)}$${toB64url(hash)}`;
}

export async function hashPassword(
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await pbkdf2Sha256(password, salt, iterations, HASH_BYTES);
  return formatPasswordHash({ iterations, salt, hash });
}

export interface PasswordCheck {
  readonly ok: boolean;
  /** The stored hash used fewer iterations than configured: store a new hash after login. */
  readonly needsRehash: boolean;
}

/** Verifies with the stored iteration count. Throws if `stored` is malformed. */
export async function verifyPassword(
  password: string,
  stored: string,
  configuredIterations = PBKDF2_ITERATIONS,
): Promise<PasswordCheck> {
  const parsed = parsePasswordHash(stored);
  const hash = await pbkdf2Sha256(password, parsed.salt, parsed.iterations, HASH_BYTES);
  const ok = timingSafeEqual(hash, parsed.hash);
  return { ok, needsRehash: ok && parsed.iterations < configuredIterations };
}
