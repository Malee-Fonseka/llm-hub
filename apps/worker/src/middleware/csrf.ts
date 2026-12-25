import type { MiddlewareHandler } from "hono";
import { AppError } from "../errors.js";
import type { AppEnv } from "../types.js";
import { isApiPath } from "./session-auth.js";

// CSRF (SECURITY §4): every state-changing `/api` request, login included, must come from the
// Worker's own origin and be JSON. JSON forces a CORS preflight on cross-origin attempts, and the
// Worker never answers one with CORS headers. Runs before the session check: a forged request
// never reaches D1.

const MUTATING: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const csrfRefused = (): AppError =>
  new AppError({ code: "forbidden", httpStatus: 403, message: "Cross-origin request refused" });

/** `application/json`, optionally with parameters such as `; charset=utf-8`; case-insensitive. */
export function isJsonContentType(value: string | undefined): boolean {
  if (value === undefined) return false;
  return value.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

export function csrf(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (MUTATING.has(c.req.method) && isApiPath(c.req.path)) {
      const origin = c.req.header("origin");
      if (origin !== new URL(c.req.url).origin) throw csrfRefused();
      if (!isJsonContentType(c.req.header("content-type"))) throw csrfRefused();
    }
    await next();
  };
}
