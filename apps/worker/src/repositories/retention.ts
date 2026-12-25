import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { auditLog, loginAttempts, requestLogs } from "../db/schema.js";
import type { AgedTable, RetentionStore } from "../services/ports.js";
import { SessionRepository } from "./sessions.js";

const TABLES = {
  login_attempts: loginAttempts,
  audit_log: auditLog,
  request_logs: requestLogs,
} satisfies Record<AgedTable, unknown>;

/** The deletes of the nightly cleanup (DATA_MODEL "Retention"). */
export class RetentionRepository implements RetentionStore {
  constructor(private readonly db: Db) {}

  async deleteOldest(name: AgedTable, before: number, limit: number): Promise<number> {
    const table = TABLES[name];
    // Every table has an index on `at`, so with nothing to delete this reads next to nothing.
    const { meta } = await this.db.run(
      sql`delete from ${table} where rowid in (select rowid from ${table} where ${table.at} < ${before} order by ${table.at} limit ${limit})`,
    );
    return meta.changes;
  }

  deleteExpiredSessions(now: number, idleBefore: number): Promise<number> {
    return new SessionRepository(this.db).deleteExpired(now, idleBefore);
  }
}
