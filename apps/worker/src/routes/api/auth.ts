import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { authService, type CoreDeps } from "../../composition.js";
import {
  clearSessionCookie,
  knownBrowserCookie,
  sessionCookie,
  unauthenticated,
} from "../../middleware/session-auth.js";
import type { FullLogin } from "../../services/auth.js";
import type { SessionRecord } from "../../services/ports.js";
import type { IssuedSession } from "../../services/sessions.js";
import type { AppEnv } from "../../types.js";
import { readBody, requestInfo } from "./http.js";

// `/api/auth/*` (API.md "Auth"; SECURITY §2–3). HTTP only: parse, call the service, set cookies.
// Access levels and CSRF are enforced before these handlers (middleware/session-auth.ts, csrf.ts).

const loginBody = z.object({
  username: z.string().min(1).max(256),
  password: z.string().min(1).max(1024),
});
const codeBody = z.object({ code: z.string().min(1).max(16) });
const verifyBody = z.union([
  z.object({ code: z.string().min(1).max(16) }).strict(),
  z.object({ recoveryCode: z.string().min(1).max(64) }).strict(),
]);
const passwordBody = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().max(4096),
});

/** The session set by sessionAuth; `mfaPending` and `full` routes always have one. */
function current(c: Context<AppEnv>): SessionRecord {
  const found = c.get("session");
  if (found === undefined) throw unauthenticated();
  return found;
}

export function authRoutes(deps: CoreDeps) {
  const auth = (c: Context<AppEnv>) => authService(c.env, deps);
  const setSession = (c: Context<AppEnv>, issued: IssuedSession) => {
    const maxAge = (issued.session.expiresAt - deps.clock.now()) / 1000;
    c.header("Set-Cookie", sessionCookie(issued.token, maxAge), { append: true });
  };
  const setFullLogin = (c: Context<AppEnv>, issued: FullLogin) => {
    setSession(c, issued);
    c.header("Set-Cookie", knownBrowserCookie(issued.knownBrowser), { append: true });
  };

  return new Hono<AppEnv>()
    .post("/api/auth/login", async (c) => {
      const { username, password } = await readBody(c, loginBody);
      // An earlier session from this browser is replaced, not left behind.
      const previous = c.get("session");
      const result = await auth(c).login(username, password, requestInfo(c), previous);
      setSession(c, result);
      return c.json({ mfaRequired: true, enrollmentRequired: result.enrollmentRequired });
    })
    .post("/api/auth/totp/verify", async (c) => {
      const factor = await readBody(c, verifyBody);
      const issued = await auth(c).verifySecondFactor(current(c), factor, requestInfo(c));
      setFullLogin(c, issued);
      return c.json({ mfaPassed: true });
    })
    .post("/api/auth/totp/enroll", async (c) => {
      return c.json(await auth(c).startEnrollment(current(c)));
    })
    .post("/api/auth/totp/enroll/confirm", async (c) => {
      const { code } = await readBody(c, codeBody);
      const result = await auth(c).confirmEnrollment(current(c), code, requestInfo(c));
      setFullLogin(c, result);
      return c.json({ recoveryCodes: result.recoveryCodes });
    })
    .get("/api/auth/me", async (c) => {
      return c.json(await auth(c).me(current(c)));
    })
    .post("/api/auth/logout", async (c) => {
      const found = c.get("session");
      if (found !== undefined) await auth(c).logout(found, requestInfo(c));
      c.header("Set-Cookie", clearSessionCookie(), { append: true });
      return c.body(null, 204);
    })
    .post("/api/auth/password", async (c) => {
      const { currentPassword, newPassword } = await readBody(c, passwordBody);
      const issued = await auth(c).changePassword(
        current(c),
        currentPassword,
        newPassword,
        requestInfo(c),
      );
      setFullLogin(c, issued);
      return c.json({ revokedSessions: issued.revoked });
    })
    .post("/api/auth/sessions/revoke-others", async (c) => {
      const issued = await auth(c).revokeOtherSessions(current(c), requestInfo(c));
      setSession(c, issued);
      return c.json({ revokedSessions: issued.revoked });
    });
}
