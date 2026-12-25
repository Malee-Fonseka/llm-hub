import { errorText, log } from "../log.js";
import type { AgedTable, Clock, RetentionStore } from "./ports.js";
import { SESSION_IDLE_MS } from "./sessions.js";

// Nightly cleanup (DATA_MODEL "Retention"). Deleting is capped per night: D1 Free refuses every query
// until 00:00 UTC after 100,000 written rows in a day, and may count index entries too.

const DAY_MS = 86_400_000;

/** In this order: the request log is the biggest, so it must not hold up the others. */
export const KEEP_DAYS: readonly (readonly [AgedTable, number])[] = [
  ["login_attempts", 7],
  ["audit_log", 365],
  ["request_logs", 90],
];

/** At most 6 writes per row (`request_logs` and its indexes), so 60,000 of the 100,000. */
export const ROWS_PER_RUN = 10_000;
export const ROWS_PER_BATCH = 1_000;

export interface RetentionReport {
  /** Deleted rows per table; a table that failed holds what was deleted before that. */
  readonly deleted: Readonly<Record<AgedTable | "sessions", number>>;
  readonly failed: readonly (AgedTable | "sessions")[];
  /** The cap was reached, so there may be more; the next night continues. */
  readonly capped: boolean;
}

export interface RetentionDeps {
  readonly store: RetentionStore;
  readonly clock: Clock;
  /** Tests use small numbers. */
  readonly rowsPerRun?: number;
  readonly rowsPerBatch?: number;
}

export class RetentionService {
  constructor(private readonly deps: RetentionDeps) {}

  /** A table that fails does not stop the others; the caller decides what to do about it. */
  async run(): Promise<RetentionReport> {
    const { store, clock, rowsPerRun = ROWS_PER_RUN, rowsPerBatch = ROWS_PER_BATCH } = this.deps;
    const now = clock.now();
    const deleted = {
      sessions: 0,
      login_attempts: 0,
      audit_log: 0,
      request_logs: 0,
    };
    const failed: (keyof typeof deleted)[] = [];
    let left = rowsPerRun;

    const attempt = async (name: keyof typeof deleted, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        log("error", "retention.failed", { table: name, error: errorText(error) });
        failed.push(name);
      }
    };

    // Not in batches: one owner has a handful of sessions.
    await attempt("sessions", async () => {
      deleted.sessions = await store.deleteExpiredSessions(now, now - SESSION_IDLE_MS);
    });
    for (const [table, days] of KEEP_DAYS) {
      await attempt(table, async () => {
        while (left > 0) {
          const limit = Math.min(rowsPerBatch, left);
          const count = await store.deleteOldest(table, now - days * DAY_MS, limit);
          deleted[table] += count;
          left -= count;
          if (count < limit) return;
        }
      });
    }
    return { deleted, failed, capped: left <= 0 };
  }
}
