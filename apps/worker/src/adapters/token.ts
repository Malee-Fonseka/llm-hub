// Constant-time secret comparison (SECURITY §6). Both sides are hashed first, so the comparison
// always runs over 32 bytes and reveals nothing about the lengths.

import { timingSafeEqual } from "../lib/compare.js";
import { webCrypto } from "./crypto.js";

const encoder = new TextEncoder();

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export async function secretEquals(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  return timingSafeEqual(a, b);
}

/**
 * Tells NodeHub with which node token a connection was made, without giving it the token (SECURITY §6).
 * The Worker sets it; what a client sends under this name is replaced.
 */
export const TOKEN_HASH_HEADER = "x-node-token-hash";

export const tokenHash = (token: string): Promise<string> => webCrypto.sha256(token);

/** The token of an `Authorization: Bearer <token>` header, or undefined. Scheme case-insensitive. */
export function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer +(\S+) *$/i.exec(header);
  return match?.[1];
}
