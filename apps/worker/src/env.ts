// Validates the Worker's bindings and configuration once per isolate (CLAUDE.md: validate env with
// zod; SECURITY §7: fail closed).
import { z } from "zod";
import { InvalidEnvError, secrets } from "./settings.js";

export { InvalidEnvError };

function hasMethod(value: unknown, name: string): boolean {
  if (typeof value !== "object" || value === null) return false;
  const member: unknown = (value as Record<string, unknown>)[name];
  return typeof member === "function";
}

const binding = <T>(kind: string, method: string) =>
  z.custom<T>((value) => hasMethod(value, method), { error: `missing or invalid ${kind} binding` });

export const EnvSchema = z.object({
  DB: binding<D1Database>("D1", "prepare"),
  NODE_HUB: binding<DurableObjectNamespace>("Durable Object", "idFromName"),
  ASSETS: binding<Fetcher>("assets", "fetch"),
  ...secrets,
});

export type ValidatedEnv = z.infer<typeof EnvSchema>;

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
