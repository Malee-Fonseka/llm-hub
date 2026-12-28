import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { SqlDatabase, SqlResult, SqlStatement } from "@llm-hub/worker/db/client";

// Node's SQLite with the methods of D1 that Drizzle calls, so that both platforms share the repositories (ADR-024).
// Everything has already happened when a method returns: only the answer is a promise.

/** Runs the work completely or not at all. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  // IMMEDIATE waits for another program that is writing. A lock that comes later could fail at once.
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite has already undone everything after some errors, such as a full disk. A ROLLBACK
    // would then fail, too, and hide the real error.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

class Statement implements SqlStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly values: readonly unknown[] = [],
  ) {}

  bind(...values: unknown[]): SqlStatement {
    return new Statement(this.db, this.sql, values);
  }
  run(): Promise<SqlResult> {
    return answer(() => this.execute());
  }
  all(): Promise<SqlResult> {
    return this.run();
  }
  raw(): Promise<unknown[][]> {
    return answer(() => {
      const statement = this.db.prepare(this.sql);
      statement.setReturnArrays(true);
      // Safe: that is what `setReturnArrays` is for; the types do not know it.
      return statement.all(...this.input()) as unknown as unknown[][];
    });
  }

  execute(): SqlResult {
    const before = this.changes();
    const results = this.db.prepare(this.sql).all(...this.input());
    return { results, meta: { changes: this.changes() - before } };
  }

  /** Refuses what D1 refuses. Node 26 would store `undefined` as NULL without a word. */
  private input(): SQLInputValue[] {
    for (const value of this.values) {
      const known = ["string", "number", "boolean"].includes(typeof value);
      if (!known && value !== null && !ArrayBuffer.isView(value)) {
        throw new TypeError(`cannot store a value of the type ${typeof value}`);
      }
    }
    return this.values as SQLInputValue[];
  }
  private changes(): number {
    return Number(this.db.prepare("SELECT total_changes() AS n").get()?.n);
  }
}

export function sqlDatabase(db: DatabaseSync): SqlDatabase {
  return {
    prepare: (sql) => new Statement(db, sql),
    batch: (statements) =>
      answer(() =>
        transaction(db, () =>
          statements.map((statement) => {
            if (!(statement instanceof Statement))
              throw new TypeError("not a statement of this database");
            return statement.execute();
          }),
        ),
      ),
  };
}

/** Does the work now. An error becomes a rejection, as from D1. */
export function answer<T>(work: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(work());
  });
}
