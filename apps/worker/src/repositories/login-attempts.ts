import { and, desc, eq, gt, notLike, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { loginAttempts } from "../db/schema.js";
import {
  KNOWN_BROWSER_SOURCE,
  type AttemptLimit,
  type LoginAttempt,
  type LoginAttemptStore,
} from "../services/ports.js";

/** Login attempts (DATA_MODEL `login_attempts`): the inputs of the lockout rules (SECURITY §2). */
export class LoginAttemptRepository implements LoginAttemptStore {
  constructor(private readonly db: Db) {}

  async begin(attempt: LoginAttempt, limits: readonly AttemptLimit[]): Promise<boolean> {
    const free = limits.map((limit) => {
      // Not more rows than the limit are counted.
      const failures = this.failures(limit, attempt.at).limit(limit.max).as("failures");
      return sql`(SELECT count(*) FROM ${failures}) < ${limit.max}`;
    });
    const rows = await this.db
      .insert(loginAttempts)
      .select(
        this.db
          .select({
            id: sql<string>`${attempt.id}`.as("id"),
            ip: sql<string>`${attempt.source}`.as("ip"),
            at: sql<number>`${attempt.at}`.as("at"),
            success: sql<number>`0`.as("success"),
            stage: sql<LoginAttempt["stage"]>`${attempt.stage}`.as("stage"),
          })
          .from(sql`(SELECT 1)`)
          .where(and(...free)),
      )
      .returning({ id: loginAttempts.id });
    return rows.length === 1;
  }

  async succeeded(id: string): Promise<void> {
    await this.db.update(loginAttempts).set({ success: true }).where(eq(loginAttempts.id, id));
  }

  async reachedUntil(limit: AttemptLimit, now: number): Promise<number | undefined> {
    const oldestCounted = await this.failures(limit, now)
      .orderBy(desc(loginAttempts.at))
      .limit(1)
      .offset(limit.max - 1)
      .get();
    return oldestCounted === undefined ? undefined : oldestCounted.at + limit.windowMs;
  }

  /** The failures that a limit counts at `now`. */
  private failures(limit: AttemptLimit, now: number) {
    const who: SQL[] =
      "source" in limit
        ? [eq(loginAttempts.ip, limit.source)]
        : [
            eq(loginAttempts.stage, limit.strangersAt),
            notLike(loginAttempts.ip, `${KNOWN_BROWSER_SOURCE}%`),
          ];
    return this.db
      .select({ at: loginAttempts.at })
      .from(loginAttempts)
      .where(
        and(eq(loginAttempts.success, false), gt(loginAttempts.at, now - limit.windowMs), ...who),
      )
      .$dynamic();
  }
}
