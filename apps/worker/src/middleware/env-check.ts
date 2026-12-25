import type { MiddlewareHandler } from "hono";
import { InvalidEnvError, checkEnv } from "../env.js";
import { internalError } from "../errors.js";
import { log } from "../log.js";
import type { AppEnv } from "../types.js";

/** Fails closed with 500 `internal` when bindings or configuration are invalid. */
export function envCheck(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    try {
      checkEnv(c.env);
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
