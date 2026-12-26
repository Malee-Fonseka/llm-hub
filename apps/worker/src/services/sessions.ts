import type { Clock, Crypto, SessionRecord, SessionStore } from "./ports.js";

// Login sessions (SECURITY §3). The cookie carries a random token; D1 holds only its SHA-256.

export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;
/** `last_seen_at` is written at most this often (saves D1 writes). */
export const SESSION_TOUCH_MS = 5 * 60 * 1000;
/** A password-only session (`mfa_passed = 0`) can only reach the TOTP routes, briefly. */
export const SESSION_PENDING_MS = 15 * 60 * 1000;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface NewSession {
  readonly userId: string;
  readonly mfaPassed: boolean;
  readonly ip: string;
  readonly userAgent: string | undefined;
}

export interface IssuedSession {
  /** Goes into the cookie only; never stored or logged. */
  readonly token: string;
  readonly session: SessionRecord;
}

export interface SessionDeps {
  readonly sessions: SessionStore;
  readonly crypto: Pick<Crypto, "randomToken" | "sha256">;
  readonly clock: Clock;
}

export class SessionService {
  constructor(private readonly deps: SessionDeps) {}

  async create(input: NewSession): Promise<IssuedSession> {
    const issued = await this.issue(input);
    await this.deps.sessions.create(issued.session);
    return issued;
  }

  /**
   * The live session for a cookie token, or undefined. An expired (absolute or idle) session is
   * deleted. `last_seen_at` is refreshed when older than SESSION_TOUCH_MS.
   */
  async authenticate(token: string | undefined): Promise<SessionRecord | undefined> {
    if (token === undefined || !TOKEN_PATTERN.test(token)) return undefined;
    const idHash = await this.deps.crypto.sha256(token);
    const session = await this.deps.sessions.findByIdHash(idHash);
    if (session === undefined) return undefined;
    const now = this.deps.clock.now();
    if (now >= session.expiresAt || now - session.lastSeenAt >= SESSION_IDLE_MS) {
      await this.deps.sessions.delete(idHash);
      return undefined;
    }
    if (now - session.lastSeenAt >= SESSION_TOUCH_MS) {
      await this.deps.sessions.touch(idHash, now);
      return { ...session, lastSeenAt: now };
    }
    return session;
  }

  /**
   * Puts a new session with a new token in the place of `old` (session fixation defense, SECURITY §3).
   * Undefined when `old` has ended meanwhile, for example by a password change: then there is none.
   */
  async rotate(old: SessionRecord, input: NewSession): Promise<IssuedSession | undefined> {
    const issued = await this.issue(input);
    return (await this.deps.sessions.replace(old.idHash, issued.session)) ? issued : undefined;
  }

  async revoke(idHash: string): Promise<void> {
    await this.deps.sessions.delete(idHash);
  }

  /**
   * Ends every other session, and gives this one a new token: a copy of its cookie ends, too. It does not
   * live longer than before. Undefined when it has ended meanwhile.
   */
  async revokeOthers(
    session: SessionRecord,
  ): Promise<(IssuedSession & { readonly revoked: number }) | undefined> {
    const next = await this.withNewToken(session);
    // One step: of two requests with the same cookie only one gets a new token.
    if (!(await this.deps.sessions.replace(session.idHash, next.session))) return undefined;
    const { userId, idHash } = next.session;
    return { ...next, revoked: await this.deps.sessions.deleteOthers(userId, idHash) };
  }

  /** The same after a password change, which the owner has proved: it always leaves exactly one session. */
  async replaceAll(session: SessionRecord): Promise<IssuedSession & { readonly revoked: number }> {
    const next = await this.withNewToken(session);
    const deleted = await this.deps.sessions.replaceAll(next.session);
    return { ...next, revoked: Math.max(0, deleted - 1) }; // without the owner's own
  }

  private async issue(input: NewSession): Promise<IssuedSession> {
    const now = this.deps.clock.now();
    const token = this.deps.crypto.randomToken(32);
    const session: SessionRecord = {
      idHash: await this.deps.crypto.sha256(token),
      userId: input.userId,
      createdAt: now,
      expiresAt: now + (input.mfaPassed ? SESSION_ABSOLUTE_MS : SESSION_PENDING_MS),
      lastSeenAt: now,
      mfaPassed: input.mfaPassed,
      ip: input.ip,
      userAgent: input.userAgent ?? null,
    };
    return { token, session };
  }

  private async withNewToken(session: SessionRecord): Promise<IssuedSession> {
    const token = this.deps.crypto.randomToken(32);
    return { token, session: { ...session, idHash: await this.deps.crypto.sha256(token) } };
  }
}
