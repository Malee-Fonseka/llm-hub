import type { MiddlewareHandler } from "hono";
import { SECURITY_HEADERS } from "../lib/security-headers.js";
import type { AppEnv } from "../types.js";
import { setResponseHeaders } from "./response-headers.js";

const NO_STORE_PREFIXES = ["/api", "/v1"] as const;

/** True for `/api`, `/api/...`, `/v1`, `/v1/...` (not `/apix`). */
export function isNoStorePath(path: string): boolean {
  return NO_STORE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function securityHeaders(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    setResponseHeaders(
      c,
      isNoStorePath(c.req.path)
        ? { ...SECURITY_HEADERS, "Cache-Control": "no-store" }
        : SECURITY_HEADERS,
    );
  };
}
