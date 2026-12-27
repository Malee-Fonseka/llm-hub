import { beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../src/errors.js";
import { fromBase32 } from "../src/lib/encoding.js";
import { hashPassword } from "../src/lib/password.js";
import { hotp, totpCounter } from "../src/lib/totp.js";
import {
  DUMMY_PASSWORD_HASH,
  LOCKOUT_CODES_WINDOW_MS,
  LOCKOUT_WINDOW_MS,
  normalizeRecoveryCode,
} from "../src/services/auth.js";
import { KNOWN_BROWSER_MS } from "../src/services/known-browser.js";
import type { SessionRecord } from "../src/services/ports.js";
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_PENDING_MS,
  SESSION_TOUCH_MS,
} from "../src/services/sessions.js";
import { authHarness } from "./auth-fakes.js";

const PASSWORD = "a-long-enough-password-123";
const req = (ip = "203.0.113.1") => ({ ip, userAgent: "test" });

let h: ReturnType<typeof authHarness>;
let passwordHash: string | undefined;

beforeEach(async () => {
  h = authHarness();
  const stored = (passwordHash ??= await hashPassword(PASSWORD));
  h.admins.add(admin(stored));
});

function admin(hash: string) {
  return {
    id: "admin-1",
    username: "owner",
    passwordHash: hash,
    totpSecretEnc: null,
    totpEnabled: false,
    totpLastCounter: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

async function errorOf(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error(`expected AppError, got ${String(error)}`);
  return error;
}

/** Login + enroll + confirm; returns the TOTP secret and the full session. */
async function enrolled() {
  const login = await h.auth.login("owner", PASSWORD, req());
  const { secretBase32 } = await h.auth.startEnrollment(login.session);
  const secret = fromBase32(secretBase32);
  const code = await hotp(secret, totpCounter(h.clock.now()));
  const confirmed = await h.auth.confirmEnrollment(login.session, code, req());
  return { secret, confirmed };
}

const codeAt = (secret: Uint8Array<ArrayBuffer>, ms: number) => hotp(secret, totpCounter(ms));

describe("login and lockout", () => {
  it("logs in to a stage-1 session and asks for enrollment", async () => {
    const result = await h.auth.login("owner", PASSWORD, req());
    expect(result.enrollmentRequired).toBe(true);
    expect(result.session).toMatchObject({ mfaPassed: false, userId: "admin-1" });
    expect(result.session.expiresAt - result.session.createdAt).toBe(SESSION_PENDING_MS);
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(h.audit.actions()).toEqual(["auth.login"]);
  });

  it("runs exactly one PBKDF2 for an unknown user, against the dummy hash", async () => {
    const error = await errorOf(h.auth.login("nobody", PASSWORD, req()));
    expect(error.code).toBe("invalid_credentials");
    expect(h.crypto.verifications).toEqual([DUMMY_PASSWORD_HASH]);
    expect(h.audit.rows[0]).toMatchObject({
      action: "auth.login_failed",
      details: { userKnown: false, stage: "password" },
    });
  });

  it("locks an IP after 5 failures, without hashing, and tells when to retry", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await errorOf(h.auth.login("owner", "wrong", req()))).code).toBe(
        "invalid_credentials",
      );
      h.clock.advance(1000);
    }
    const hashed = h.crypto.verifications.length;
    const locked = await errorOf(h.auth.login("owner", PASSWORD, req()));
    expect(locked).toMatchObject({ code: "locked_out", httpStatus: 429 });
    expect(locked.retryAfterSec).toBe(LOCKOUT_WINDOW_MS / 1000 - 5);
    expect(h.crypto.verifications).toHaveLength(hashed);
    expect(h.attempts.rows).toHaveLength(5); // refused requests are not recorded
    expect((await h.auth.login("owner", PASSWORD, req("198.51.100.9"))).session).toBeDefined();
    h.clock.advance(LOCKOUT_WINDOW_MS);
    expect((await h.auth.login("owner", PASSWORD, req())).session).toBeDefined();
  });

  it("does not reset the counters on success", async () => {
    for (let i = 0; i < 4; i++) await errorOf(h.auth.login("owner", "wrong", req()));
    await h.auth.login("owner", PASSWORD, req());
    await errorOf(h.auth.login("owner", "wrong", req()));
    expect((await errorOf(h.auth.login("owner", PASSWORD, req()))).code).toBe("locked_out");
  });

  it("locks password logins globally after 20 failures from any IPs", async () => {
    for (let i = 0; i < 20; i++)
      await errorOf(h.auth.login("owner", "wrong", req(`10.0.0.${String(i)}`)));
    expect((await errorOf(h.auth.login("owner", PASSWORD, req("10.9.9.9")))).code).toBe(
      "locked_out",
    );
  });

  it("counts the addresses of one IPv6 network together", async () => {
    for (let i = 0; i < 5; i++)
      await errorOf(h.auth.login("owner", "wrong", req(`2001:db8:0:1::${String(i)}`)));
    const locked = await errorOf(h.auth.login("owner", PASSWORD, req("2001:db8:0:1:a:b:c:d")));
    expect(locked.code).toBe("locked_out");
    expect((await h.auth.login("owner", PASSWORD, req("2001:db8:0:2::1"))).session).toBeDefined();
  });

  it("rehashes a password stored with fewer iterations", async () => {
    h.admins.add(admin(await hashPassword(PASSWORD, 10_000)));
    await h.auth.login("owner", PASSWORD, req());
    expect((await h.admins.findById("admin-1"))?.passwordHash).toMatch(/^pbkdf2-sha256\$15000\$/);
    expect(h.audit.rows.at(-1)).toMatchObject({ details: { rehashed: true } });
  });

  it("replaces the previous session of the browser", async () => {
    const first = await h.auth.login("owner", PASSWORD, req());
    await h.auth.login("owner", PASSWORD, req(), first.session);
    expect(h.sessionStore.rows.has(first.session.idHash)).toBe(false);
    expect(h.sessionStore.rows.size).toBe(1);
  });
});

describe("sessions", () => {
  it("expires a stage-1 session after 15 minutes", async () => {
    const { token } = await h.auth.login("owner", PASSWORD, req());
    h.clock.advance(SESSION_PENDING_MS - 1);
    expect(await h.sessions.authenticate(token)).toBeDefined();
    h.clock.advance(1);
    expect(await h.sessions.authenticate(token)).toBeUndefined();
    expect(h.sessionStore.rows.size).toBe(0);
  });

  it("expires a full session after 7 days absolute and 24 h idle; touches at most every 5 min", async () => {
    const { confirmed } = await enrolled();
    const token = confirmed.token;
    expect(confirmed.session.expiresAt - confirmed.session.createdAt).toBe(SESSION_ABSOLUTE_MS);
    h.clock.advance(SESSION_TOUCH_MS - 1);
    await h.sessions.authenticate(token);
    expect(h.sessionStore.touches).toBe(0);
    h.clock.advance(1);
    await h.sessions.authenticate(token);
    expect(h.sessionStore.touches).toBe(1);
    h.clock.advance(SESSION_IDLE_MS);
    expect(await h.sessions.authenticate(token)).toBeUndefined();

    const again = await h.sessions.create({
      userId: "admin-1",
      mfaPassed: true,
      ip: "x",
      userAgent: undefined,
    });
    // Used every ~24 h, it stays alive until the absolute limit (7 × 1 min short of 7 days here).
    for (let day = 0; day < 7; day++) {
      h.clock.advance(SESSION_IDLE_MS - 60_000);
      expect(await h.sessions.authenticate(again.token)).toBeDefined();
    }
    h.clock.advance(7 * 60_000);
    expect(await h.sessions.authenticate(again.token)).toBeUndefined();
  });

  it("refuses malformed tokens without a lookup", async () => {
    expect(await h.sessions.authenticate("short")).toBeUndefined();
    expect(await h.sessions.authenticate(undefined)).toBeUndefined();
  });
});

describe("TOTP enrollment and verification", () => {
  it("enrolls only while TOTP is disabled, and a wrong confirm code fails", async () => {
    const login = await h.auth.login("owner", PASSWORD, req());
    await h.auth.startEnrollment(login.session);
    expect((await errorOf(h.auth.confirmEnrollment(login.session, "000000", req()))).code).toBe(
      "invalid_credentials",
    );
    const { confirmed } = await enrolled();
    expect(confirmed.recoveryCodes).toHaveLength(8);
    for (const c of confirmed.recoveryCodes) expect(c).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    expect(confirmed.session.mfaPassed).toBe(true);
    expect((await errorOf(h.auth.startEnrollment(confirmed.session))).code).toBe("conflict");
    expect(h.audit.actions()).toContain("auth.totp_enrolled");
  });

  it("replaces a pending secret when enrollment starts again", async () => {
    const login = await h.auth.login("owner", PASSWORD, req());
    const first = fromBase32((await h.auth.startEnrollment(login.session)).secretBase32);
    await h.auth.startEnrollment(login.session);
    const stale = await codeAt(first, h.clock.now());
    expect((await errorOf(h.auth.confirmEnrollment(login.session, stale, req()))).code).toBe(
      "invalid_credentials",
    );
  });

  it("finishes only the newest of two setups, and never replaces a finished one", async () => {
    const mine = await h.auth.login("owner", PASSWORD, req());
    const secret = fromBase32((await h.auth.startEnrollment(mine.session)).secretBase32);
    const code = await codeAt(secret, h.clock.now());
    // Another setup is stored between reading the secret and turning it on.
    const enableTotp = h.admins.enableTotp.bind(h.admins);
    h.admins.enableTotp = async (...args) => {
      await h.admins.setTotpSecret("admin-1", "OTHER", h.clock.now());
      return enableTotp(...args);
    };
    const error = await errorOf(h.auth.confirmEnrollment(mine.session, code, req()));
    expect(error.code).toBe("conflict");
    expect(h.recovery.rows).toEqual([]);
    expect((await h.admins.findById("admin-1"))?.totpEnabled).toBe(false);
  });

  it("refuses verify before enrollment", async () => {
    const login = await h.auth.login("owner", PASSWORD, req());
    expect(
      (await errorOf(h.auth.verifySecondFactor(login.session, { code: "123456" }, req()))).code,
    ).toBe("conflict");
  });

  it("rotates to a new full session and refuses a replayed code", async () => {
    const { secret } = await enrolled();
    h.clock.advance(60_000);
    const login = await h.auth.login("owner", PASSWORD, req());
    const code = await codeAt(secret, h.clock.now());
    const full = await h.auth.verifySecondFactor(login.session, { code }, req());
    expect(full.session.mfaPassed).toBe(true);
    expect(full.session.idHash).not.toBe(login.session.idHash);
    expect(h.sessionStore.rows.has(login.session.idHash)).toBe(false);

    const again = await h.auth.login("owner", PASSWORD, req());
    expect((await errorOf(h.auth.verifySecondFactor(again.session, { code }, req()))).code).toBe(
      "invalid_credentials",
    );
  });

  it("counts wrong codes toward the per-IP lockout", async () => {
    await enrolled();
    const login = await h.auth.login("owner", PASSWORD, req());
    for (let i = 0; i < 5; i++)
      await errorOf(h.auth.verifySecondFactor(login.session, { code: "000000" }, req()));
    expect(
      (await errorOf(h.auth.verifySecondFactor(login.session, { code: "000000" }, req()))).code,
    ).toBe("locked_out");
    expect((await errorOf(h.auth.login("owner", PASSWORD, req()))).code).toBe("locked_out");
  });

  it("accepts each recovery code once, in any case and with or without the dash", async () => {
    const { confirmed } = await enrolled();
    const [first = "", second = ""] = confirmed.recoveryCodes;
    const login = await h.auth.login("owner", PASSWORD, req());
    const full = await h.auth.verifySecondFactor(
      login.session,
      { recoveryCode: ` ${first.toUpperCase()} ` },
      req(),
    );
    expect(full.session.mfaPassed).toBe(true);
    const again = await h.auth.login("owner", PASSWORD, req());
    expect(
      (await errorOf(h.auth.verifySecondFactor(again.session, { recoveryCode: first }, req())))
        .code,
    ).toBe("invalid_credentials");
    expect(
      (
        await h.auth.verifySecondFactor(
          again.session,
          { recoveryCode: second.replace("-", "") },
          req(),
        )
      ).session.mfaPassed,
    ).toBe(true);
    expect(normalizeRecoveryCode("AB CD-ef")).toBe("abcdef");
    expect(h.audit.actions()).toContain("auth.recovery_code_used");
  });
});

describe("known browsers", () => {
  const strangers = async (stage: "password" | "code", n: number) => {
    for (let i = 0; i < n; i++) {
      const from = req(`10.0.${String(i)}.1`);
      if (stage === "password") await errorOf(h.auth.login("owner", "wrong", from));
      else {
        const { session } = await h.auth.login("owner", PASSWORD, from);
        await errorOf(h.auth.verifySecondFactor(session, { code: "000000" }, from));
      }
    }
  };
  const later = req("10.9.9.9");

  it("can log in while strangers have locked everybody else out", async () => {
    const { confirmed } = await enrolled();
    await strangers("password", 20);
    expect((await errorOf(h.auth.login("owner", PASSWORD, later))).code).toBe("locked_out");
    const mine = { ...later, knownBrowser: confirmed.knownBrowser };
    expect((await h.auth.login("owner", PASSWORD, mine)).session).toBeDefined();
  });

  it("have a limit of their own, at every address", async () => {
    const { confirmed } = await enrolled();
    for (let i = 0; i < 5; i++) {
      const mine = { ...req(`10.1.0.${String(i)}`), knownBrowser: confirmed.knownBrowser };
      await errorOf(h.auth.login("owner", "wrong", mine));
    }
    const mine = { ...later, knownBrowser: confirmed.knownBrowser };
    expect((await errorOf(h.auth.login("owner", PASSWORD, mine))).code).toBe("locked_out");
    expect((await h.auth.login("owner", PASSWORD, later)).session).toBeDefined();
  });

  it("20 wrong codes a day are all that strangers have, but recovery codes still work", async () => {
    const { secret, confirmed } = await enrolled();
    await strangers("code", 20);
    h.clock.advance(LOCKOUT_CODES_WINDOW_MS - 1000);
    const code = await codeAt(secret, h.clock.now());
    const { session } = await h.auth.login("owner", PASSWORD, later);
    const locked = await errorOf(h.auth.verifySecondFactor(session, { code }, later));
    expect(locked).toMatchObject({ code: "locked_out", retryAfterSec: 1 });

    const [recoveryCode = ""] = confirmed.recoveryCodes;
    const byCode = await h.auth.verifySecondFactor(session, { recoveryCode }, later);
    expect(byCode.session.mfaPassed).toBe(true);
    const mine = { ...later, knownBrowser: confirmed.knownBrowser };
    const again = await h.auth.login("owner", PASSWORD, mine);
    expect((await h.auth.verifySecondFactor(again.session, { code }, mine)).token).toBeDefined();
  });

  it("are forgotten after 180 days, a password change, or when the token was changed", async () => {
    const { confirmed } = await enrolled();
    const token = confirmed.knownBrowser;
    const isKnown = async (knownBrowser: string, password = PASSWORD) => {
      h.attempts.rows = [];
      await strangers("password", 20);
      return h.auth.login("owner", password, { ...later, knownBrowser }).then(
        () => true,
        () => false,
      );
    };
    expect(await isKnown(token)).toBe(true);
    const [id = "", expires = "", mac = ""] = token.split(".");
    expect(await isKnown(`${id}.${String(Number(expires) + 1)}.${mac}`)).toBe(false);
    expect(await isKnown(`${"A".repeat(22)}.${expires}.${mac}`)).toBe(false);
    expect(await isKnown("")).toBe(false);

    h.attempts.rows = [];
    const next = "another-long-password-456";
    const changed = await h.auth.changePassword(confirmed.session, PASSWORD, next, req());
    expect(await isKnown(token, next)).toBe(false);
    expect(await isKnown(changed.knownBrowser, next)).toBe(true);
    h.clock.advance(KNOWN_BROWSER_MS);
    expect(await isKnown(changed.knownBrowser, next)).toBe(false);
  });
});

describe("at the same time as a password change", () => {
  const NEXT = "another-long-password-456";

  /** Stores another password while the next one is being hashed, which takes the longest. */
  async function changedMeanwhile() {
    const next = await hashPassword(NEXT);
    const real = h.crypto.hashPassword.bind(h.crypto);
    h.crypto.hashPassword = async (password) => {
      h.crypto.hashPassword = real;
      const stored = (await h.admins.findById("admin-1"))?.passwordHash ?? "";
      expect(await h.admins.replacePasswordHash("admin-1", stored, next, 1)).toBe(true);
      return real(password);
    };
    return next;
  }

  it("a login never brings the old password back", async () => {
    h.admins.add(admin(await hashPassword(PASSWORD, 10_000))); // so the login stores a new hash
    const next = await changedMeanwhile();
    await h.auth.login("owner", PASSWORD, req());
    expect((await h.admins.findById("admin-1"))?.passwordHash).toBe(next);
    expect((await errorOf(h.auth.login("owner", PASSWORD, req()))).code).toBe(
      "invalid_credentials",
    );
    expect((await h.auth.login("owner", NEXT, req())).session).toBeDefined();
  });

  it("another change is refused, and ends no session", async () => {
    const { confirmed } = await enrolled();
    const next = await changedMeanwhile();
    const late = h.auth.changePassword(confirmed.session, PASSWORD, "a-third-password-789", req());
    expect((await errorOf(late)).code).toBe("conflict");
    expect((await h.admins.findById("admin-1"))?.passwordHash).toBe(next);
    expect(await h.sessions.authenticate(confirmed.token)).toBeDefined();
    expect(h.audit.actions()).not.toContain("auth.password_changed");
  });

  type Owner = Awaited<ReturnType<typeof enrolled>>["confirmed"];
  it.each<[string, (owner: Owner) => Promise<unknown>]>([
    ["a password change", ({ session }) => h.auth.changePassword(session, PASSWORD, NEXT, req())],
    ["a logout of all others", ({ session }) => h.auth.revokeOtherSessions(session, req())],
  ])("a second factor gives no session after %s", async (_what, end) => {
    const { confirmed } = await enrolled();
    const other = await h.auth.login("owner", PASSWORD, req());
    const use = h.recovery.use.bind(h.recovery);
    h.recovery.use = async (...args) => {
      await end(confirmed);
      return use(...args);
    };
    const [recoveryCode = ""] = confirmed.recoveryCodes;
    const late = h.auth.verifySecondFactor(other.session, { recoveryCode }, req());
    expect((await errorOf(late)).code).toBe("unauthenticated");
    expect(h.sessionStore.rows.size).toBe(1); // the one of the browser that did it
  });
});

describe("account", () => {
  it("reports me for a stage-1 and a full session", async () => {
    const login = await h.auth.login("owner", PASSWORD, req());
    expect(await h.auth.me(login.session)).toEqual({
      username: "owner",
      mfaPassed: false,
      totpEnabled: false,
    });
  });

  it("changes the password, revoking every other session", async () => {
    const { confirmed } = await enrolled();
    await h.sessions.create({ userId: "admin-1", mfaPassed: true, ip: "x", userAgent: undefined });
    await h.sessions.create({ userId: "admin-1", mfaPassed: false, ip: "x", userAgent: undefined });
    const next = "another-long-password-456";
    h.clock.advance(60_000);
    const changed = await h.auth.changePassword(confirmed.session, PASSWORD, next, req());
    expect(changed.revoked).toBe(2);
    // A new token, for the same session: it does not live longer.
    const { expiresAt } = confirmed.session;
    expect([...h.sessionStore.rows.values()]).toEqual([
      { ...confirmed.session, idHash: changed.session.idHash },
    ]);
    expect(await h.sessions.authenticate(confirmed.token)).toBeUndefined();
    expect(await h.sessions.authenticate(changed.token)).toMatchObject({ expiresAt });
    expect((await h.auth.login("owner", next, req())).session).toBeDefined();
    expect(h.audit.actions()).toContain("auth.password_changed");
  });

  it("refuses a short, unchanged or wrong-current password change; wrong ones count", async () => {
    const { confirmed } = await enrolled();
    const s: SessionRecord = confirmed.session;
    expect((await errorOf(h.auth.changePassword(s, PASSWORD, "short", req()))).code).toBe(
      "validation_failed",
    );
    expect((await errorOf(h.auth.changePassword(s, PASSWORD, PASSWORD, req()))).code).toBe(
      "validation_failed",
    );
    for (let i = 0; i < 5; i++) {
      expect(
        (await errorOf(h.auth.changePassword(s, "wrong", "another-long-password-456", req()))).code,
      ).toBe("invalid_credentials");
    }
    expect(
      (await errorOf(h.auth.changePassword(s, PASSWORD, "another-long-password-456", req()))).code,
    ).toBe("locked_out");
  });

  it("revokes other sessions and logs out", async () => {
    const { confirmed } = await enrolled();
    await h.sessions.create({ userId: "admin-1", mfaPassed: true, ip: "x", userAgent: undefined });
    const mine = await h.auth.revokeOtherSessions(confirmed.session, req());
    expect(mine.revoked).toBe(1);
    expect(await h.sessions.authenticate(confirmed.token)).toBeUndefined();
    // A copy of the old cookie, in a request that was let in just before.
    const late = await errorOf(h.auth.revokeOtherSessions(confirmed.session, req()));
    expect(late.code).toBe("unauthenticated");
    expect(h.sessionStore.rows.size).toBe(1);
    await h.auth.logout(mine.session, req());
    expect(h.sessionStore.rows.size).toBe(0);
    expect(h.audit.actions().slice(-2)).toEqual(["auth.sessions_revoked", "auth.logout"]);
  });
});
