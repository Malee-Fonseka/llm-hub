import type { MiddlewareHandler } from "hono";
import { internalError } from "../errors.js";
import { log } from "../log.js";
import { InvalidEnvError } from "../settings.js";
import type { AppEnv } from "../types.js";

/** Fails closed with 500 `internal` when `check` throws `InvalidEnvError`: settings are missing or invalid. */
export function envCheck(check: (env: object) => unknown): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    try {
      check(c.env);
    } catch (error) {
      if (!(error instanceof InvalidEnvError)) throw error;
      log("error", "invalid_configuration", {
        requestId: c.get("requestId"),
        issues: error.issues.join("; "),
      });
      throw internalError();
    }
    await next();
  };
}
