import type { MiddlewareHandler } from "hono";
import { bearerToken } from "../adapters/token.js";
import { log } from "../log.js";
import { invalidApiKey, type ApiKeyAuthenticator } from "../services/api-key-auth.js";
import type { Settings } from "../settings.js";
import type { AppEnv } from "../types.js";
import { isV1Path } from "./errors.js";

/**
 * API key check for everything under `/v1` (SECURITY §5), before the body is read (BACKLOG D6).
 * Secure by default: unknown `/v1` paths need a key too. Sets `apiKey` for the routes.
 */
export function apiKeyAuth(
  authFor: (env: Settings) => ApiKeyAuthenticator,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!isV1Path(c.req.path)) {
      c.set("apiKey", undefined);
      await next();
      return;
    }
    const auth = authFor(c.env);
    const result = await auth.check(bearerToken(c.req.header("authorization")));
    if (!result.ok) {
      // The caller gets one answer for every reason; only the log says which.
      log("warn", "apikey.auth_failed", {
        requestId: c.get("requestId"),
        reason: result.reason,
        keyId: result.keyId,
      });
      throw invalidApiKey();
    }
    c.set("apiKey", result.key);
    c.executionCtx.waitUntil(auth.touch(result.key));
    await next();
  };
}
