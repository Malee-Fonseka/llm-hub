import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./sqlite-d1.js";

/** A newer version of llm-hub has changed the database: this one could damage it. */
export class NewerDatabaseError extends Error {}

// The table of `wrangler d1 migrations apply`, so that a database or backup from Cloudflare says itself what it has.
const TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

/** Applies the files that the database does not have yet, in order. Returns their names. */
export function migrate(db: DatabaseSync, folder: string): string[] {
  const files = readdirSync(folder)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (files.length === 0) throw new Error(`no migrations in ${folder}`);

  db.exec(TABLE);
  const applied = () =>
    new Set(
      db
        .prepare("SELECT name FROM d1_migrations")
        .all()
        .map((row) => row.name),
    );
  const unknown = [...applied()].filter((name) => !files.includes(String(name)));
  if (unknown.length > 0) {
    throw new NewerDatabaseError(
      `The database belongs to a newer version of llm-hub (${unknown.join(", ")}). Start that version, or restore an older backup.`,
    );
  }

  return files.filter((name) => {
    try {
      return transaction(db, () => {
        // Asked again now that nobody else can write: another program may have been faster.
        if (applied().has(name)) return false;
        db.exec(readFileSync(join(folder, name), "utf8"));
        db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
        return true;
      });
    } catch (error) {
      throw new Error(`migration ${name} failed`, { cause: error });
    }
  });
}
