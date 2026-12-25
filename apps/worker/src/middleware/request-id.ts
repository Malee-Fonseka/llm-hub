import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { log } from "../log.js";
import type { Clock, IdGen } from "../services/ports.js";
import type { AppEnv } from "../types.js";
import { setResponseHeaders } from "./response-headers.js";

/**
 * Gives every request a new UUIDv7 (a client-sent id is never trusted), returns it as
 * `x-request-id`, and writes one access log line (SECURITY §11: no bodies, no query strings).
 */
export function requestId(deps: { ids: IdGen; clock: Clock }): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const id = deps.ids.newId();
    const startedAt = deps.clock.now();
    c.set("requestId", id);

    await next();

    setResponseHeaders(c, { "x-request-id": id });
    log("info", "request", {
      requestId: id,
      method: c.req.method,
      // Pattern of the final matched handler (e.g. `/health`), never the raw URL or query.
      route: routePath(c, -1),
      status: c.res.status,
      latencyMs: deps.clock.now() - startedAt,
      // Public id of the API key, on authenticated /v1 requests only.
      keyId: c.get("apiKey")?.keyId,
    });
  };
}
