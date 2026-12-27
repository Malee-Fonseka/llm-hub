import { webCrypto } from "../src/adapters/crypto.js";
import { AuthService } from "../src/services/auth.js";
import {
  KNOWN_BROWSER_SOURCE,
  type AdminRecord,
  type AdminStore,
  type AttemptLimit,
  type AuditLog,
  type Crypto,
  type LoginAttempt,
  type LoginAttemptStore,
  type RecoveryCodeStore,
  type SessionRecord,
  type SessionStore,
} from "../src/services/ports.js";
import { SessionService } from "../src/services/sessions.js";

// In-memory stores and a controllable clock for service tests.

export const TOTP_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

export class FakeClock {
  constructor(public t = 1_800_000_000_000) {}
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export class FakeAdmins implements AdminStore {
  rows = new Map<string, AdminRecord>();
  add(row: AdminRecord) {
    this.rows.set(row.id, row);
  }
  findById(id: string) {
    return Promise.resolve(this.rows.get(id));
  }
  findByUsername(username: string) {
    return Promise.resolve([...this.rows.values()].find((r) => r.username === username));
  }
  private patch(id: string, p: Partial<AdminRecord>) {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, ...p });
    return Promise.resolve();
  }
  async replacePasswordHash(id: string, from: string, to: string, now: number) {
    if (this.rows.get(id)?.passwordHash !== from) return false;
    await this.patch(id, { passwordHash: to, updatedAt: now });
    return true;
  }
  async setTotpSecret(id: string, totpSecretEnc: string, now: number) {
    if (this.rows.get(id)?.totpEnabled !== false) return false;
    await this.patch(id, { totpSecretEnc, totpLastCounter: null, updatedAt: now });
    return true;
  }
  async enableTotp(id: string, totpSecretEnc: string, counter: number, now: number) {
    const row = this.rows.get(id);
    if (row?.totpEnabled !== false || row.totpSecretEnc !== totpSecretEnc) return false;
    await this.patch(id, { totpEnabled: true, totpLastCounter: counter, updatedAt: now });
    return true;
  }
  async advanceTotpCounter(id: string, counter: number, now: number) {
    const row = this.rows.get(id);
    if (!row || (row.totpLastCounter !== null && row.totpLastCounter >= counter)) return false;
    await this.patch(id, { totpLastCounter: counter, updatedAt: now });
    return true;
  }
}

export class FakeSessions implements SessionStore {
  rows = new Map<string, SessionRecord>();
  touches = 0;
  create(s: SessionRecord) {
    this.rows.set(s.idHash, s);
    return Promise.resolve();
  }
  findByIdHash(h: string) {
    return Promise.resolve(this.rows.get(h));
  }
  touch(h: string, now: number) {
    const s = this.rows.get(h);
    if (s) this.rows.set(h, { ...s, lastSeenAt: now });
    this.touches++;
    return Promise.resolve();
  }
  delete(h: string) {
    this.rows.delete(h);
    return Promise.resolve();
  }
  deleteOthers(userId: string, keep: string) {
    let n = 0;
    for (const [h, s] of this.rows) {
      if (s.userId === userId && h !== keep) {
        this.rows.delete(h);
        n++;
      }
    }
    return Promise.resolve(n);
  }
  replace(h: string, s: SessionRecord) {
    if (!this.rows.delete(h)) return Promise.resolve(false);
    this.rows.set(s.idHash, s);
    return Promise.resolve(true);
  }
  async replaceAll(s: SessionRecord) {
    const n = await this.deleteOthers(s.userId, "");
    await this.create(s);
    return n;
  }
}

export class FakeAttempts implements LoginAttemptStore {
  rows: (LoginAttempt & { success: boolean })[] = [];
  private failures(limit: AttemptLimit, now: number) {
    return this.rows
      .filter(
        (r) =>
          !r.success &&
          r.at > now - limit.windowMs &&
          ("source" in limit
            ? r.source === limit.source
            : r.stage === limit.strangersAt && !r.source.startsWith(KNOWN_BROWSER_SOURCE)),
      )
      .map((r) => r.at)
      .sort((a, b) => b - a);
  }
  begin(attempt: LoginAttempt, limits: readonly AttemptLimit[]) {
    const free = limits.every((l) => this.failures(l, attempt.at).length < l.max);
    if (free) this.rows.push({ ...attempt, success: false });
    return Promise.resolve(free);
  }
  succeeded(id: string) {
    this.rows = this.rows.map((r) => (r.id === id ? { ...r, success: true } : r));
    return Promise.resolve();
  }
  reachedUntil(limit: AttemptLimit, now: number) {
    const at = this.failures(limit, now)[limit.max - 1];
    return Promise.resolve(at === undefined ? undefined : at + limit.windowMs);
  }
}

export class FakeRecovery implements RecoveryCodeStore {
  rows: { userId: string; codeHash: string; usedAt: number | null }[] = [];
  replaceAll(userId: string, codes: readonly { id: string; codeHash: string }[]) {
    this.rows = [
      ...this.rows.filter((r) => r.userId !== userId),
      ...codes.map((c) => ({ userId, codeHash: c.codeHash, usedAt: null })),
    ];
    return Promise.resolve();
  }
  use(userId: string, codeHash: string, now: number) {
    const row = this.rows.find(
      (r) => r.userId === userId && r.codeHash === codeHash && r.usedAt === null,
    );
    if (row) row.usedAt = now;
    return Promise.resolve(row !== undefined);
  }
}

export class FakeAudit implements AuditLog {
  rows: Parameters<AuditLog["write"]>[0][] = [];
  write(e: Parameters<AuditLog["write"]>[0]) {
    this.rows.push(e);
    return Promise.resolve();
  }
  actions() {
    return this.rows.map((r) => r.action);
  }
}

/** The real crypto adapter, counting password verifications. */
export function spyingCrypto(): Crypto & { verifications: string[] } {
  const verifications: string[] = [];
  return {
    ...webCrypto,
    verifications,
    verifyPassword(password, stored) {
      verifications.push(stored);
      return webCrypto.verifyPassword(password, stored);
    },
  };
}

export function authHarness() {
  const clock = new FakeClock();
  const admins = new FakeAdmins();
  const sessionStore = new FakeSessions();
  const attempts = new FakeAttempts();
  const recovery = new FakeRecovery();
  const audit = new FakeAudit();
  const crypto = spyingCrypto();
  let n = 0;
  const ids = { newId: () => `id-${String(++n)}` };
  const sessions = new SessionService({ sessions: sessionStore, crypto, clock });
  const auth = new AuthService({
    admins,
    sessions,
    attempts,
    recovery,
    audit,
    crypto,
    clock,
    ids,
    totpKey: TOTP_KEY,
  });
  return { clock, admins, sessionStore, attempts, recovery, audit, crypto, sessions, auth };
}
