import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { AppError } from "../errors.js";
import { KNOWN_BROWSER_MS } from "../services/known-browser.js";
import type { SessionService } from "../services/sessions.js";
import type { Settings } from "../settings.js";
import type { AppEnv } from "../types.js";

// Session check for every `/api` route (SECURITY §3, API "Conventions"). Secure by default: a
// route is `full` unless API_ACCESS lists it, so a new route cannot be left open by forgetting a
// marker. The route-table test (test/api-access.test.ts) keeps API_ACCESS equal to API.md.

export const SESSION_COOKIE = "__Host-session";
/** Marks a browser that has logged in before (services/known-browser.ts). It opens nothing. */
export const KNOWN_BROWSER_COOKIE = "__Host-known-browser";

/**
 * `public`: no session needed (one is still loaded when the cookie is present). `mfaPending`: any
 * live session, also after the password only. `full`: a session that passed the second factor.
 */
export type AccessLevel = "public" | "mfaPending" | "full";

/** The exceptions to `full`, keyed by `METHOD /path` (API.md "Auth"). */
export const API_ACCESS: Readonly<Record<string, Exclude<AccessLevel, "full">>> = {
  "POST /api/auth/login": "public",
  "POST /api/auth/logout": "public",
  "POST /api/auth/totp/verify": "mfaPending",
  "POST /api/auth/totp/enroll": "mfaPending",
  "POST /api/auth/totp/enroll/confirm": "mfaPending",
  "GET /api/auth/me": "mfaPending",
};

export function accessLevel(method: string, path: string): AccessLevel {
  // HEAD is answered by the GET route.
  const key = `${method === "HEAD" ? "GET" : method} ${path}`;
  return Object.hasOwn(API_ACCESS, key) ? (API_ACCESS[key] ?? "full") : "full";
}

export function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

/** `__Host-` cookie: Secure, Path=/, no Domain (SECURITY §3). */
const cookie = (name: string, value: string, maxAgeSec: number): string =>
  `${name}=${value}; Path=/; Max-Age=${String(Math.max(0, Math.floor(maxAgeSec)))}; Secure; HttpOnly; SameSite=Strict`;

export const sessionCookie = (token: string, maxAgeSec: number): string =>
  cookie(SESSION_COOKIE, token, maxAgeSec);

export const knownBrowserCookie = (token: string): string =>
  cookie(KNOWN_BROWSER_COOKIE, token, KNOWN_BROWSER_MS / 1000);

export function clearSessionCookie(): string {
  return sessionCookie("", 0);
}

export const unauthenticated = (): AppError =>
  new AppError({ code: "unauthenticated", httpStatus: 401, message: "Not logged in" });

export const mfaRequired = (): AppError =>
  new AppError({
    code: "mfa_required",
    httpStatus: 401,
    message: "Complete the second factor first",
  });

export function sessionToken(c: Context<AppEnv>): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

/** Loads the session for `/api` requests and enforces the route's access level. */
export function sessionAuth(
  sessionsFor: (env: Settings) => SessionService,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!isApiPath(c.req.path)) {
      c.set("session", undefined);
      await next();
      return undefined;
    }
    const level = accessLevel(c.req.method, c.req.path);
    const token = sessionToken(c);
    const found = token === undefined ? undefined : await sessionsFor(c.env).authenticate(token);
    if (found === undefined && level !== "public") {
      // The cookie is not cleared: a request that was on its way while this browser got a new token
      // would delete that one.
      throw unauthenticated();
    }
    if (found !== undefined && level === "full" && !found.mfaPassed) throw mfaRequired();
    c.set("session", found);
    await next();
    return undefined;
  };
}
