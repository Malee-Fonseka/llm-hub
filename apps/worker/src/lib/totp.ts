import { toBase32, type Bytes } from "./encoding.js";

// TOTP (RFC 6238) over HOTP (RFC 4226): HMAC-SHA1, 6 digits, 30 s steps, ±1 step (SECURITY §2).

export const TOTP_DIGITS = 6;
export const TOTP_STEP_MS = 30_000;
export const TOTP_WINDOW = 1;
export const TOTP_SECRET_BYTES = 20;
export const TOTP_ISSUER = "llm-hub";

/** HOTP value for `counter`, zero-padded to `digits`. */
export async function hotp(secret: Bytes, counter: number, digits = TOTP_DIGITS): Promise<string> {
  const message = new Uint8Array(8);
  // 64-bit big-endian counter; counters stay far below 2^53.
  new DataView(message.buffer).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = (mac[19] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    ((mac[offset + 1] ?? 0) << 16) |
    ((mac[offset + 2] ?? 0) << 8) |
    (mac[offset + 3] ?? 0);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The TOTP time step for a time in epoch ms. */
export function totpCounter(nowMs: number): number {
  return Math.floor(nowMs / TOTP_STEP_MS);
}

/**
 * Checks a 6-digit code against the current step ±1. Returns the matched counter, or undefined.
 * Counters at or below `lastCounter` are skipped, so an accepted code cannot be replayed.
 * The caller must store the returned counter (atomically) before treating the code as used.
 */
export async function verifyTotp(
  secret: Bytes,
  code: string,
  nowMs: number,
  lastCounter?: number | null,
): Promise<number | undefined> {
  if (!/^[0-9]{6}$/.test(code)) return undefined;
  const current = totpCounter(nowMs);
  let matched: number | undefined;
  // Every candidate is computed, so the time taken does not show which step matched.
  for (let counter = current - TOTP_WINDOW; counter <= current + TOTP_WINDOW; counter++) {
    const value = await hotp(secret, counter);
    const fresh = lastCounter === undefined || lastCounter === null || counter > lastCounter;
    if (value === code && fresh && matched === undefined) matched = counter;
  }
  return matched;
}

/** The `otpauth://` URL an authenticator app reads (from a QR code). */
export function otpauthUrl(account: string, secret: Uint8Array, issuer = TOTP_ISSUER): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret: toBase32(secret, false),
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_MS / 1000),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
