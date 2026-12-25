import { and, eq, lt, ne, or } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { sessions } from "../db/schema.js";
import type { SessionStore } from "../services/ports.js";

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

export const USER_AGENT_MAX = 256;

const row = (session: NewSession): NewSession => ({
  ...session,
  userAgent: session.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
});

/** Login sessions (DATA_MODEL `sessions`), keyed by the SHA-256 of the cookie token. */
export class SessionRepository implements SessionStore {
  constructor(private readonly db: Db) {}

  async create(session: NewSession): Promise<void> {
    await this.db.insert(sessions).values(row(session));
  }

  async findByIdHash(idHash: string): Promise<Session | undefined> {
    return this.db.select().from(sessions).where(eq(sessions.idHash, idHash)).get();
  }

  async touch(idHash: string, now: number): Promise<void> {
    await this.db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.idHash, idHash));
  }

  async setMfaPassed(idHash: string): Promise<void> {
    await this.db.update(sessions).set({ mfaPassed: true }).where(eq(sessions.idHash, idHash));
  }

  async delete(idHash: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.idHash, idHash));
  }

  /** Deletes every session of the user except `keepIdHash`; returns how many. */
  async deleteOthers(userId: string, keepIdHash: string): Promise<number> {
    const rows = await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.idHash, keepIdHash)))
      .returning({ idHash: sessions.idHash });
    return rows.length;
  }

  async renew(idHash: string, newIdHash: string): Promise<boolean> {
    const rows = await this.db
      .update(sessions)
      .set({ idHash: newIdHash })
      .where(eq(sessions.idHash, idHash))
      .returning({ idHash: sessions.idHash });
    return rows.length === 1;
  }

  async replaceAll(session: NewSession): Promise<number> {
    const [deleted] = await this.db.batch([
      this.db
        .delete(sessions)
        .where(eq(sessions.userId, session.userId))
        .returning({ idHash: sessions.idHash }),
      this.db.insert(sessions).values(row(session)),
    ]);
    return deleted.length;
  }

  /** Deletes sessions past their absolute expiry or idle since `idleBefore`; returns how many. */
  async deleteExpired(now: number, idleBefore: number): Promise<number> {
    const rows = await this.db
      .delete(sessions)
      .where(or(lt(sessions.expiresAt, now), lt(sessions.lastSeenAt, idleBefore)))
      .returning({ idHash: sessions.idHash });
    return rows.length;
  }
}
