// The settings that the app needs on every platform (ADR-017). Each platform checks its own complete set
// with these secrets in it (CLAUDE.md: validate env with zod; SECURITY §7: fail closed).
import { z } from "zod";
import type { SqlDatabase } from "./db/client.js";

export const NODE_TOKEN_MIN_LENGTH = 32;

/** Standard base64 of exactly 32 bytes (a 256-bit key). The value is never part of a message. */
const base64Key32 = z.string({ error: "missing secret" }).refine(
  (value) => {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value.trim())) return false;
    return atob(value.trim()).length === 32;
  },
  { error: "must be standard base64 of 32 bytes (openssl rand -base64 32)" },
);

/** Secrets join in the task that first uses them. */
export const secrets = {
  // SECURITY §6. The issue message must not include the value: zod's default for `min` does not.
  NODE_TOKEN: z.string({ error: "missing secret" }).min(NODE_TOKEN_MIN_LENGTH, {
    error: `must be at least ${String(NODE_TOKEN_MIN_LENGTH)} characters`,
  }),
  // SECURITY §2: encrypts the TOTP secret at rest (AES-256-GCM).
  TOTP_ENC_KEY: base64Key32,
  // SECURITY §5: HMAC key for API keys. Changing it invalidates every key.
  API_KEY_PEPPER: base64Key32,
};

/** `c.env` for the routes. On Cloudflare it has more in it, which only Cloudflare's own files use. */
export type Settings = Readonly<z.infer<z.ZodObject<typeof secrets>>> & {
  readonly DB: SqlDatabase;
};

export class InvalidEnvError extends Error {
  /** Field paths only; values are never included (they may be secrets). */
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid Worker configuration: ${issues.join(", ")}`);
    this.name = "InvalidEnvError";
    this.issues = issues;
  }
}
