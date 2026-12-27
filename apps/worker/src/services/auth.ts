import { validatePassword } from "../lib/admin-bootstrap.js";
import { toBase32 } from "../lib/encoding.js";
import { AppError } from "../errors.js";
import { clientNetwork } from "../lib/client-network.js";
import { issueKnownBrowser, knownBrowserId, type KnownBrowserDeps } from "./known-browser.js";
import {
  KNOWN_BROWSER_SOURCE,
  type AdminRecord,
  type AdminStore,
  type AttemptLimit,
  type AuditEvent,
  type AuditLog,
  type Clock,
  type Crypto,
  type IdGen,
  type LoginAttemptStore,
  type LoginStage,
  type RecoveryCodeStore,
  type SessionRecord,
} from "./ports.js";
import type { IssuedSession, SessionService } from "./sessions.js";

// Admin login (SECURITY §2–3, API "Auth"): password → stage-1 session → TOTP (or a recovery code)
// → a new full session. Lockout, enrollment, recovery codes, password change and audit.

export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_PER_SOURCE = 5;
/** Wrong passwords of all strangers together, within the same window. */
export const LOCKOUT_GLOBAL = 20;
/**
 * Wrong codes of all strangers together. A guess is right 3 times in a million, and only somebody who
 * has the password can guess: over a longer time, 20 a day leave no useful chance.
 */
export const LOCKOUT_CODES = 20;
export const LOCKOUT_CODES_WINDOW_MS = 24 * 60 * 60 * 1000;
export const RECOVERY_CODE_COUNT = 8;

/**
 * Verified instead of a real hash when the username is unknown, so every login runs exactly one
 * PBKDF2 and timing does not reveal which usernames exist. Its password is not known to anyone.
 */
export const DUMMY_PASSWORD_HASH =
  "pbkdf2-sha256$15000$ncsuOoPoUl4xApCZnAAHbQ$QsB6j6zAWnzvgiS9QENIyjqN0nu6UOV6NZc8C7qznyE";

/** Whose browser it is when the username is unknown: checked all the same, and never right. */
const NOBODY = { id: "", passwordHash: DUMMY_PASSWORD_HASH };

const notLoggedIn = (): AppError =>
  new AppError({ code: "unauthenticated", httpStatus: 401, message: "Not logged in" });

export const invalidCredentials = (): AppError =>
  new AppError({ code: "invalid_credentials", httpStatus: 401, message: "Invalid credentials" });

const lockedOut = (retryAfterSec: number): AppError =>
  new AppError({
    code: "locked_out",
    httpStatus: 429,
    message: "Too many failed attempts; try again later",
    retryAfterSec,
  });

const conflict = (message: string): AppError =>
  new AppError({ code: "conflict", httpStatus: 409, message });

const invalidInput = (message: string, field: string): AppError =>
  new AppError({
    code: "validation_failed",
    httpStatus: 400,
    message,
    details: { fields: [field] },
  });

/** Lowercase, without dashes or spaces: how recovery codes are hashed and compared. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, "");
}

export interface RequestInfo {
  readonly ip: string;
  readonly userAgent: string | undefined;
  /** The cookie of a known browser, not checked yet. */
  readonly knownBrowser?: string | undefined;
}

export interface AuthDeps {
  readonly admins: AdminStore;
  readonly sessions: SessionService;
  readonly attempts: LoginAttemptStore;
  readonly recovery: RecoveryCodeStore;
  readonly audit: AuditLog;
  readonly crypto: Crypto;
  readonly clock: Clock;
  readonly ids: IdGen;
  /** TOTP_ENC_KEY (standard base64 of 32 bytes). */
  readonly totpKey: string;
}

export interface LoginResult extends IssuedSession {
  readonly enrollmentRequired: boolean;
}

/** After the second factor: the browser is known from now on. */
export interface FullLogin extends IssuedSession {
  /** Goes into a cookie of its own (known-browser.ts). */
  readonly knownBrowser: string;
}

export interface Me {
  readonly username: string;
  readonly mfaPassed: boolean;
  readonly totpEnabled: boolean;
}

export type SecondFactor = { readonly code: string } | { readonly recoveryCode: string };

export class AuthService {
  constructor(private readonly deps: AuthDeps) {}

  // ── Lockout ────────────────────────────────────────────────────────────────────────────────

  /**
   * Counts the attempt as failed before anything is checked, and returns its id. Throws `locked_out`
   * when a limit is reached: that costs no hashing, and is not recorded.
   */
  private async beginAttempt(
    stage: LoginStage,
    request: RequestInfo,
    owner: Pick<AdminRecord, "id" | "passwordHash">,
    all?: Pick<AttemptLimit, "max" | "windowMs">,
  ): Promise<string> {
    const at = this.deps.clock.now();
    const browser = await knownBrowserId(this.browserDeps, request.knownBrowser, owner, at);
    const source =
      browser === undefined ? clientNetwork(request.ip) : `${KNOWN_BROWSER_SOURCE}${browser}`;
    const limits: AttemptLimit[] = [
      { source, max: LOCKOUT_PER_SOURCE, windowMs: LOCKOUT_WINDOW_MS },
    ];
    // What strangers do must not lock a known browser: it has the same limit for itself.
    if (all !== undefined) {
      limits.push(browser === undefined ? { strangersAt: stage, ...all } : { source, ...all });
    }
    const id = this.deps.ids.newId();
    if (await this.deps.attempts.begin({ id, source, at, stage }, limits)) return id;
    const until = await Promise.all(limits.map((l) => this.deps.attempts.reachedUntil(l, at)));
    const waitMs = Math.max(...until.map((t) => (t ?? at) - at));
    throw lockedOut(Math.max(1, Math.ceil(waitMs / 1000)));
  }

  private get browserDeps(): KnownBrowserDeps {
    return { crypto: this.deps.crypto, key: this.deps.totpKey };
  }

  /** The attempt was right. */
  private async attemptSucceeded(id: string, audit: AuditEvent): Promise<void> {
    await Promise.all([this.deps.attempts.succeeded(id), this.audit(audit)]);
  }

  private audit(event: AuditEvent): Promise<void> {
    return this.deps.audit.write({
      ...event,
      id: this.deps.ids.newId(),
      at: this.deps.clock.now(),
    });
  }

  // ── Login ──────────────────────────────────────────────────────────────────────────────────

  async login(
    username: string,
    password: string,
    request: RequestInfo,
    previous?: SessionRecord,
  ): Promise<LoginResult> {
    const { ip } = request;
    const admin = await this.deps.admins.findByUsername(username);
    const attempt = await this.beginAttempt("password", request, admin ?? NOBODY, {
      max: LOCKOUT_GLOBAL,
      windowMs: LOCKOUT_WINDOW_MS,
    });
    // Exactly one PBKDF2 whether or not the user exists.
    const check = await this.deps.crypto.verifyPassword(
      password,
      admin?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );
    if (admin === undefined || !check.ok) {
      await this.audit({
        action: "auth.login_failed",
        details: { userKnown: admin !== undefined, stage: "password" },
        ip,
      });
      throw invalidCredentials();
    }
    if (check.needsRehash) {
      const hash = await this.deps.crypto.hashPassword(password);
      // Only the hash that was checked: the password may have been changed in the meantime.
      const now = this.deps.clock.now();
      await this.deps.admins.replacePasswordHash(admin.id, admin.passwordHash, hash, now);
    }
    if (previous !== undefined) await this.deps.sessions.revoke(previous.idHash);
    const issued = await this.deps.sessions.create({
      userId: admin.id,
      mfaPassed: false,
      ip: request.ip,
      userAgent: request.userAgent,
    });
    await this.attemptSucceeded(attempt, {
      action: "auth.login",
      targetType: "admin",
      targetId: admin.id,
      details: { rehashed: check.needsRehash },
      ip,
    });
    return { ...issued, enrollmentRequired: !admin.totpEnabled };
  }

  // ── Second factor ──────────────────────────────────────────────────────────────────────────

  /** Stage-1 session + TOTP code or recovery code → a new full session. */
  async verifySecondFactor(
    session: SessionRecord,
    factor: SecondFactor,
    request: RequestInfo,
  ): Promise<FullLogin> {
    if (session.mfaPassed) throw conflict("This session has already passed the second factor");
    const admin = await this.adminOf(session);
    if (!admin.totpEnabled || admin.totpSecretEnc === null) {
      throw conflict("TOTP is not set up yet: enroll first");
    }
    const { ip } = request;
    // Recovery codes are too long to guess, so they stay a way in when others have used up the codes.
    const attempt = await this.beginAttempt(
      "totp",
      request,
      admin,
      "code" in factor ? { max: LOCKOUT_CODES, windowMs: LOCKOUT_CODES_WINDOW_MS } : undefined,
    );
    const now = this.deps.clock.now();
    let accepted: boolean;
    let method: "totp" | "recovery_code";
    if ("code" in factor) {
      method = "totp";
      const secret = await this.deps.crypto.aesGcmDecrypt(this.deps.totpKey, admin.totpSecretEnc);
      const counter = await this.deps.crypto.verifyTotp(
        secret,
        factor.code,
        now,
        admin.totpLastCounter,
      );
      accepted =
        counter !== undefined &&
        (await this.deps.admins.advanceTotpCounter(admin.id, counter, now));
    } else {
      method = "recovery_code";
      const hash = await this.deps.crypto.sha256(normalizeRecoveryCode(factor.recoveryCode));
      accepted = await this.deps.recovery.use(admin.id, hash, now);
    }
    if (!accepted) {
      await this.audit({
        action: "auth.totp_failed",
        targetType: "admin",
        targetId: admin.id,
        details: { method },
        ip,
      });
      throw invalidCredentials();
    }
    await this.attemptSucceeded(attempt, {
      action: method === "totp" ? "auth.totp_verified" : "auth.recovery_code_used",
      targetType: "admin",
      targetId: admin.id,
      ip,
    });
    return this.fullLogin(session, admin, request);
  }

  // ── Enrollment ─────────────────────────────────────────────────────────────────────────────

  /** Stores a new pending secret (replacing an earlier pending one). Only while TOTP is off. */
  async startEnrollment(
    session: SessionRecord,
  ): Promise<{ otpauthUrl: string; secretBase32: string }> {
    const admin = await this.adminOf(session);
    if (admin.totpEnabled) throw conflict("TOTP is already enabled");
    const secret = this.deps.crypto.newTotpSecret();
    const sealed = await this.deps.crypto.aesGcmEncrypt(this.deps.totpKey, secret);
    if (!(await this.deps.admins.setTotpSecret(admin.id, sealed, this.deps.clock.now()))) {
      throw conflict("TOTP is already enabled");
    }
    await this.audit({
      action: "auth.totp_enroll_started",
      targetType: "admin",
      targetId: admin.id,
    });
    return {
      otpauthUrl: this.deps.crypto.otpauthUrl(admin.username, secret),
      secretBase32: toBase32(secret, false),
    };
  }

  /** Confirms the pending secret: enables TOTP, returns 8 recovery codes, rotates the session (D5). */
  async confirmEnrollment(
    session: SessionRecord,
    code: string,
    request: RequestInfo,
  ): Promise<FullLogin & { recoveryCodes: string[] }> {
    const admin = await this.adminOf(session);
    if (admin.totpEnabled) throw conflict("TOTP is already enabled");
    if (admin.totpSecretEnc === null) throw conflict("Start the enrollment first");
    const { ip } = request;
    const attempt = await this.beginAttempt("totp", request, admin);
    const now = this.deps.clock.now();
    const secret = await this.deps.crypto.aesGcmDecrypt(this.deps.totpKey, admin.totpSecretEnc);
    const counter = await this.deps.crypto.verifyTotp(secret, code, now, null);
    if (counter === undefined) {
      await this.audit({
        action: "auth.totp_failed",
        targetType: "admin",
        targetId: admin.id,
        details: { method: "enroll" },
        ip,
      });
      throw invalidCredentials();
    }
    if (!(await this.deps.admins.enableTotp(admin.id, admin.totpSecretEnc, counter, now))) {
      throw conflict("The setup was started again: use the newest code picture");
    }
    const recoveryCodes = this.newRecoveryCodes();
    await this.deps.recovery.replaceAll(
      admin.id,
      await Promise.all(
        recoveryCodes.map(async (c) => ({
          id: this.deps.ids.newId(),
          codeHash: await this.deps.crypto.sha256(normalizeRecoveryCode(c)),
        })),
      ),
    );
    await this.attemptSucceeded(attempt, {
      action: "auth.totp_enrolled",
      targetType: "admin",
      targetId: admin.id,
      ip,
    });
    return { ...(await this.fullLogin(session, admin, request)), recoveryCodes };
  }

  /** `xxxxx-xxxxx`: 10 base32 characters (50 bits) each. */
  private newRecoveryCodes(): string[] {
    return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const chars = toBase32(this.deps.crypto.randomBytes(7), false).slice(0, 10).toLowerCase();
      return `${chars.slice(0, 5)}-${chars.slice(5)}`;
    });
  }

  // ── Account ────────────────────────────────────────────────────────────────────────────────

  async me(session: SessionRecord): Promise<Me> {
    const admin = await this.adminOf(session);
    return {
      username: admin.username,
      mfaPassed: session.mfaPassed,
      totpEnabled: admin.totpEnabled,
    };
  }

  async logout(session: SessionRecord, request: RequestInfo): Promise<void> {
    await this.deps.sessions.revoke(session.idHash);
    await this.audit({
      action: "auth.logout",
      targetType: "admin",
      targetId: session.userId,
      ip: request.ip,
    });
  }

  /**
   * Verifies the current password and stores the new hash. Every session and known browser ends, also a
   * copy of this one's cookies: this browser gets new ones.
   */
  async changePassword(
    session: SessionRecord,
    currentPassword: string,
    newPassword: string,
    request: RequestInfo,
  ): Promise<FullLogin & { revoked: number }> {
    const problem = validatePassword(newPassword);
    if (problem !== undefined) throw invalidInput(`New password: ${problem}`, "newPassword");
    if (newPassword === currentPassword) {
      throw invalidInput("The new password must differ from the current one", "newPassword");
    }
    const { ip } = request;
    const admin = await this.adminOf(session);
    const attempt = await this.beginAttempt("password", request, admin);
    const check = await this.deps.crypto.verifyPassword(currentPassword, admin.passwordHash);
    if (!check.ok) {
      await this.audit({
        action: "auth.password_change_failed",
        targetType: "admin",
        targetId: admin.id,
        ip,
      });
      throw invalidCredentials();
    }
    const hash = await this.deps.crypto.hashPassword(newPassword);
    const now = this.deps.clock.now();
    if (!(await this.deps.admins.replacePasswordHash(admin.id, admin.passwordHash, hash, now))) {
      throw conflict("The password was changed at the same time: try again");
    }
    const issued = await this.deps.sessions.replaceAll(session);
    await this.attemptSucceeded(attempt, {
      action: "auth.password_changed",
      targetType: "admin",
      targetId: admin.id,
      details: { revokedSessions: issued.revoked },
      ip,
    });
    const owner = { id: admin.id, passwordHash: hash };
    return { ...issued, knownBrowser: await issueKnownBrowser(this.browserDeps, owner, now) };
  }

  async revokeOtherSessions(
    session: SessionRecord,
    request: RequestInfo,
  ): Promise<IssuedSession & { revoked: number }> {
    const issued = await this.deps.sessions.revokeOthers(session);
    if (issued === undefined) throw notLoggedIn();
    await this.audit({
      action: "auth.sessions_revoked",
      targetType: "admin",
      targetId: session.userId,
      details: { revokedSessions: issued.revoked },
      ip: request.ip,
    });
    return issued;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────────────────────

  private async fullLogin(
    session: SessionRecord,
    admin: AdminRecord,
    { ip, userAgent }: RequestInfo,
  ): Promise<FullLogin> {
    const full = { userId: admin.id, mfaPassed: true, ip, userAgent };
    const issued = await this.deps.sessions.rotate(session, full);
    if (issued === undefined) throw notLoggedIn();
    return {
      ...issued,
      knownBrowser: await issueKnownBrowser(this.browserDeps, admin, this.deps.clock.now()),
    };
  }

  /** The session's admin. A session whose admin is gone cannot be used. */
  private async adminOf(session: SessionRecord): Promise<AdminRecord> {
    const admin = await this.deps.admins.findById(session.userId);
    if (admin === undefined) {
      await this.deps.sessions.revoke(session.idHash);
      throw notLoggedIn();
    }
    return admin;
  }
}
