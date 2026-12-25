// Validates the Worker's bindings and configuration once per isolate (CLAUDE.md: validate env with
// zod; SECURITY §7: fail closed). Secrets join the schema in the task that first uses them.
import { z } from "zod";

function hasMethod(value: unknown, name: string): boolean {
  if (typeof value !== "object" || value === null) return false;
  const member: unknown = (value as Record<string, unknown>)[name];
  return typeof member === "function";
}

const binding = <T>(kind: string, method: string) =>
  z.custom<T>((value) => hasMethod(value, method), { error: `missing or invalid ${kind} binding` });

export const NODE_TOKEN_MIN_LENGTH = 32;

/** Standard base64 of exactly 32 bytes (a 256-bit key). The value is never part of a message. */
const base64Key32 = z.string({ error: "missing secret" }).refine(
  (value) => {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value.trim())) return false;
    return atob(value.trim()).length === 32;
  },
  { error: "must be standard base64 of 32 bytes (openssl rand -base64 32)" },
);

export const EnvSchema = z.object({
  DB: binding<D1Database>("D1", "prepare"),
  NODE_HUB: binding<DurableObjectNamespace>("Durable Object", "idFromName"),
  ASSETS: binding<Fetcher>("assets", "fetch"),
  // SECURITY §6. The issue message must not include the value: zod's default for `min` does not.
  NODE_TOKEN: z.string({ error: "missing secret" }).min(NODE_TOKEN_MIN_LENGTH, {
    error: `must be at least ${String(NODE_TOKEN_MIN_LENGTH)} characters`,
  }),
  // SECURITY §2: encrypts the TOTP secret at rest (AES-256-GCM).
  TOTP_ENC_KEY: base64Key32,
  // SECURITY §5: HMAC key for API keys. Changing it invalidates every key.
  API_KEY_PEPPER: base64Key32,
});

export type ValidatedEnv = z.infer<typeof EnvSchema>;

export class InvalidEnvError extends Error {
  /** Field paths only; values are never included (they may be secrets). */
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid Worker configuration: ${issues.join(", ")}`);
    this.name = "InvalidEnvError";
    this.issues = issues;
  }
}

/** Parses the env or throws `InvalidEnvError`. Pure: no caching. */
export function parseEnv(env: unknown): ValidatedEnv {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    throw new InvalidEnvError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}

// The env object is the same for every request of an isolate, so each one is checked once.
const checked = new WeakMap<object, ValidatedEnv | InvalidEnvError>();

/** `parseEnv` with a per-isolate cache. Throws the same `InvalidEnvError` on every call. */
export function checkEnv(env: object): ValidatedEnv {
  let outcome = checked.get(env);
  if (outcome === undefined) {
    try {
      outcome = parseEnv(env);
    } catch (error) {
      if (!(error instanceof InvalidEnvError)) throw error;
      outcome = error;
    }
    checked.set(env, outcome);
  }
  if (outcome instanceof InvalidEnvError) throw outcome;
  return outcome;
}
