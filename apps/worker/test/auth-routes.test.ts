import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { fromBase32 } from "../src/lib/encoding.js";
import { hashPassword } from "../src/lib/password.js";
import { hotp, totpCounter } from "../src/lib/totp.js";
import { AdminRepository } from "../src/repositories/admin.js";
import { FakeClock } from "./auth-fakes.js";
import { db, resetAuthTables } from "./db-helpers.js";

const BASE = "https://llm-hub.test";
const PASSWORD = "a-long-enough-password-123";
const COOKIE =
  /^__Host-session=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=(\d+); Secure; HttpOnly; SameSite=Strict$/;
const KNOWN_BROWSER =
  /^(__Host-known-browser=[^;]+); Path=\/; Max-Age=15552000; Secure; HttpOnly; SameSite=Strict$/;
const CLEARED = "__Host-session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict";

let clock: FakeClock;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  await resetAuthTables();
  await new AdminRepository(db()).create({
    id: "0193b7f2-6c1e-7a3b-8c4d-000000000001",
    username: "owner",
    passwordHash: await hashPassword(PASSWORD),
    now: Date.now(),
  });
  clock = new FakeClock(Date.now());
  app = createApp({ clock });
});

function call(
  path: string,
  init: { body?: unknown; token?: string; method?: string; ip?: string; cookie?: string } = {},
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "CF-Connecting-IP": init.ip ?? "203.0.113.5",
    Origin: BASE,
  };
  if (init.token !== undefined) headers.Cookie = `__Host-session=${init.token}`;
  if (init.cookie !== undefined) headers.Cookie = init.cookie;
  return app.request(
    `${BASE}${path}`,
    {
      method: init.method ?? (init.body === undefined && path.endsWith("/me") ? "GET" : "POST"),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    },
    env,
  );
}

function cookieOf(res: Response): { token: string; maxAge: number } {
  const match = COOKIE.exec(res.headers.getSetCookie()[0] ?? "");
  if (match === null)
    throw new Error(`no session cookie: ${String(res.headers.get("set-cookie"))}`);
  return { token: match[1] ?? "", maxAge: Number(match[2]) };
}

async function login(ip?: string) {
  const res = await call("/api/auth/login", {
    body: { username: "owner", password: PASSWORD },
    ...(ip === undefined ? {} : { ip }),
  });
  expect(res.status).toBe(200);
  return { res, ...cookieOf(res) };
}

/** Login → enroll → confirm. Returns the TOTP secret, the codes and the full token. */
async function enroll() {
  const stage1 = await login();
  const enrollRes = await call("/api/auth/totp/enroll", { token: stage1.token });
  const { secretBase32 } = await enrollRes.json<{ secretBase32: string }>();
  const secret = fromBase32(secretBase32);
  const code = await hotp(secret, totpCounter(clock.now()));
  const res = await call("/api/auth/totp/enroll/confirm", { token: stage1.token, body: { code } });
  expect(res.status).toBe(200);
  const { recoveryCodes } = await res.json<{ recoveryCodes: string[] }>();
  const knownBrowser = KNOWN_BROWSER.exec(res.headers.getSetCookie()[1] ?? "")?.[1];
  return {
    secret,
    secretBase32,
    recoveryCodes,
    knownBrowser,
    stage1: stage1.token,
    ...cookieOf(res),
  };
}

describe("auth routes", () => {
  it("runs the whole first login: password, enrollment, confirm, me, logout", async () => {
    const stage1 = await login();
    expect(await stage1.res.json()).toEqual({ mfaRequired: true, enrollmentRequired: true });
    expect(stage1.maxAge).toBe(15 * 60);

    const me1 = await call("/api/auth/me", { token: stage1.token });
    expect(await me1.json()).toEqual({ username: "owner", mfaPassed: false, totpEnabled: false });

    const enrollRes = await call("/api/auth/totp/enroll", { token: stage1.token });
    expect(enrollRes.status).toBe(200);
    expect(await enrollRes.clone().json()).toMatchObject({
      otpauthUrl: expect.stringMatching(
        /^otpauth:\/\/totp\/llm-hub:owner\?secret=[A-Z2-7]{32}&/,
      ) as unknown,
      secretBase32: expect.stringMatching(/^[A-Z2-7]{32}$/) as unknown,
    });

    const { recoveryCodes, token, maxAge, stage1: old } = await enroll();
    expect(recoveryCodes).toHaveLength(8);
    expect(maxAge).toBe(7 * 24 * 3600);
    expect(token).not.toBe(old);

    // Fixation defense: the stage-1 token is dead. Its cookie is not cleared: the answer may arrive
    // after the one with the new cookie.
    const dead = await call("/api/auth/me", { token: old });
    expect(dead.status).toBe(401);
    expect(await dead.json()).toEqual({
      error: { code: "unauthenticated", message: "Not logged in" },
    });
    expect(dead.headers.get("set-cookie")).toBeNull();

    const me2 = await call("/api/auth/me", { token });
    expect(await me2.json()).toEqual({ username: "owner", mfaPassed: true, totpEnabled: true });

    const out = await call("/api/auth/logout", { token });
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toBe(CLEARED);
    expect((await call("/api/auth/me", { token })).status).toBe(401);
  });

  it("logs in with TOTP later and rotates the token", async () => {
    const { secret } = await enroll();
    clock.advance(60_000);
    const stage1 = await login();
    expect(await stage1.res.json()).toEqual({ mfaRequired: true, enrollmentRequired: false });
    const code = await hotp(secret, totpCounter(clock.now()));
    const res = await call("/api/auth/totp/verify", { token: stage1.token, body: { code } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mfaPassed: true });
    const full = cookieOf(res);
    expect(full.token).not.toBe(stage1.token);
    expect((await call("/api/auth/me", { token: stage1.token })).status).toBe(401);
    expect((await call("/api/auth/me", { token: full.token })).status).toBe(200);

    // The same code again (a new login) is a replay.
    const again = await login();
    const replay = await call("/api/auth/totp/verify", { token: again.token, body: { code } });
    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ error: { code: "invalid_credentials" } });
  });

  it("accepts a recovery code once", async () => {
    const { recoveryCodes } = await enroll();
    const code = recoveryCodes[0] ?? "";
    const first = await login();
    const ok = await call("/api/auth/totp/verify", {
      token: first.token,
      body: { recoveryCode: code },
    });
    expect(ok.status).toBe(200);
    const second = await login();
    const reused = await call("/api/auth/totp/verify", {
      token: second.token,
      body: { recoveryCode: code },
    });
    expect(reused.status).toBe(401);
  });

  it("answers the error cases with the right codes", async () => {
    const noCookie = await call("/api/auth/me");
    expect(noCookie.status).toBe(401);
    expect(noCookie.headers.get("set-cookie")).toBeNull();

    const wrong = await call("/api/auth/login", { body: { username: "owner", password: "nope" } });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({
      error: { code: "invalid_credentials", message: "Invalid credentials" },
    });
    expect(wrong.headers.get("set-cookie")).toBeNull();

    const bad = await call("/api/auth/login", { body: { username: "owner" } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({
      error: { code: "validation_failed", details: { fields: ["password"] } },
    });

    const stage1 = await login();
    const pending = await call("/api/auth/password", {
      token: stage1.token,
      body: { currentPassword: PASSWORD, newPassword: "another-long-password-456" },
    });
    expect(pending.status).toBe(401);
    expect(await pending.json()).toMatchObject({ error: { code: "mfa_required" } });

    const notEnrolled = await call("/api/auth/totp/verify", {
      token: stage1.token,
      body: { code: "123456" },
    });
    expect(notEnrolled.status).toBe(409);

    const { token } = await enroll();
    expect((await call("/api/auth/totp/enroll", { token })).status).toBe(409);

    expect((await call("/api/auth/logout")).status).toBe(204);
  });

  it("locks an IP out with 429 and Retry-After", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await call("/api/auth/login", {
        body: { username: "owner", password: "nope" },
        ip: "198.51.100.7",
      });
      expect(res.status).toBe(401);
    }
    const locked = await call("/api/auth/login", {
      body: { username: "owner", password: PASSWORD },
      ip: "198.51.100.7",
    });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(890);
    expect(await locked.json()).toMatchObject({ error: { code: "locked_out" } });
    expect(
      (
        await call("/api/auth/login", {
          body: { username: "owner", password: PASSWORD },
          ip: "198.51.100.8",
        })
      ).status,
    ).toBe(200);
  });

  it("remembers a browser after a full login, so that strangers cannot lock it out", async () => {
    expect((await login()).res.headers.getSetCookie()).toHaveLength(1);
    const { knownBrowser = "" } = await enroll();
    for (let i = 0; i < 20; i++) {
      const body = { username: "owner", password: "nope" };
      await call("/api/auth/login", { body, ip: `198.51.100.${String(i)}` });
    }
    const right = { body: { username: "owner", password: PASSWORD }, ip: "192.0.2.1" };
    expect((await call("/api/auth/login", right)).status).toBe(429);
    expect((await call("/api/auth/login", { ...right, cookie: knownBrowser })).status).toBe(200);
    // It is not a login.
    expect((await call("/api/auth/me", { cookie: knownBrowser })).status).toBe(401);
  });

  it("changes the password and revokes other sessions", async () => {
    const { token } = await enroll();
    const other = await login("192.0.2.1");
    const res = await call("/api/auth/password", {
      token,
      body: { currentPassword: PASSWORD, newPassword: "another-long-password-456" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revokedSessions: 1 });
    expect((await call("/api/auth/me", { token: other.token })).status).toBe(401);
    // A copy of this browser's own cookie ends, too.
    expect((await call("/api/auth/me", { token })).status).toBe(401);
    const mine = cookieOf(res);
    const revoke = await call("/api/auth/sessions/revoke-others", { token: mine.token });
    expect(await revoke.json()).toEqual({ revokedSessions: 0 });
    expect((await call("/api/auth/me", { token: mine.token })).status).toBe(401);
    expect((await call("/api/auth/me", { token: cookieOf(revoke).token })).status).toBe(200);
  });

  it("stores only hashes and ciphertext, and audits without secrets", async () => {
    const { secretBase32, recoveryCodes, token } = await enroll();
    const dump = JSON.stringify(
      await env.DB.batch([
        env.DB.prepare("SELECT * FROM sessions"),
        env.DB.prepare("SELECT * FROM admin_user"),
        env.DB.prepare("SELECT * FROM recovery_codes"),
        env.DB.prepare("SELECT * FROM audit_log"),
        env.DB.prepare("SELECT * FROM login_attempts"),
      ]),
    );
    for (const secret of [token, secretBase32, PASSWORD, ...recoveryCodes]) {
      expect(dump).not.toContain(secret);
    }
    const admin = await env.DB.prepare("SELECT totp_secret_enc FROM admin_user").first<{
      totp_secret_enc: string;
    }>();
    expect(admin?.totp_secret_enc).toMatch(/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    const { results } = await env.DB.prepare(
      "SELECT action FROM audit_log ORDER BY at, rowid",
    ).all<{ action: string }>();
    expect(results.map((r) => r.action)).toEqual([
      "auth.login",
      "auth.totp_enroll_started",
      "auth.totp_enrolled",
    ]);
  });
});
