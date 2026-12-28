import { closeSync, fsyncSync, openSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** The hub's own table (`hub/storage.ts`). It belongs to one server, and it makes the table itself. */
export const HUB_TABLE = "hub_state";

/**
 * Takes out what must not come back with a backup: a session that was ended since, and the state of the hub. Also
 * makes the database one file, without a second one for the latest changes.
 */
export function withoutState(db: DatabaseSync): void {
  db.exec("PRAGMA secure_delete = ON; PRAGMA journal_mode = DELETE");
  db.exec(`DELETE FROM sessions; DROP TABLE IF EXISTS ${HUB_TABLE}`);
}

/** Whether SQLite finds the file sound, with every reference leading somewhere. */
export const isSound = (db: DatabaseSync): boolean =>
  db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok" &&
  db.prepare("PRAGMA foreign_key_check").get() === undefined;

export interface TableCount {
  readonly name: string;
  readonly rows: number;
}

export function tableNames(db: DatabaseSync): string[] {
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name",
  );
  return names.all().map(({ name }) => String(name));
}

export const countRows = (db: DatabaseSync): TableCount[] =>
  tableNames(db).map((name) => ({
    name,
    rows: Number(db.prepare(`SELECT count(*) AS n FROM "${name}"`).get()?.n),
  }));

/** Makes an empty file that only this user can read. SQLite would let everybody on the machine read it. */
export function privateFile(file: string): void {
  closeSync(openSync(file, "w", 0o600));
}

/** Returns when the file is on the disk. */
export function flush(file: string): void {
  const open = openSync(file, "r+");
  try {
    fsyncSync(open);
  } finally {
    closeSync(open);
  }
}
