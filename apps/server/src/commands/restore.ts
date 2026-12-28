import {
  chmodSync,
  copyFileSync,
  existsSync,
  closeSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { webCrypto } from "@llm-hub/worker/adapters/crypto";
import { timeStamp } from "@llm-hub/worker/scripts/time-stamp";
import { DatabaseInUseError, lockDatabase } from "../db/lock.js";
import { migrate, NewerDatabaseError } from "../db/migrate.js";
import { CommandError, type CommandContext } from "./command.js";
import {
  countRows,
  flush,
  HUB_TABLE,
  isSound,
  privateFile,
  tableNames,
  withoutState,
} from "./content.js";

/** A database in WAL mode has two more files, which belong to it by their names. */
const PARTS = ["", "-wal", "-shm"];

/**
 * Puts a backup in the place of the database: a `.db` file of `backup`, or the `.sql` file of
 * `pnpm db:backup` from Cloudflare. The new database is complete and checked before anything
 * changes, and the old one stays under another name.
 */
export async function restore(
  context: CommandContext,
  name: string,
  now = new Date(),
): Promise<void> {
  const { databaseFile, backupFolder, totpKey, migrations, say } = context;
  const source = [name, join(backupFolder, name)].find((path) => existsSync(path));
  if (source === undefined)
    throw new CommandError(`There is no file ${name}, also not in ${backupFolder}.`);

  const lock = lockStopped(databaseFile);
  const next = `${databaseFile}.new`;
  const removeNext = () => {
    for (const end of [...PARTS, "-journal"]) rmSync(next + end, { force: true });
  };
  try {
    removeNext(); // SQLite would add to the new file what a killed restore left
    privateFile(next);
    const db = load(source, next);
    let codesWork: boolean;
    try {
      prepare(db, migrations);
      for (const { name: table, rows } of countRows(db))
        say(`${String(rows).padStart(8)}  ${table}`);
      codesWork = await fits(db, totpKey);
    } finally {
      db.close();
    }
    flush(next);

    const old = `${databaseFile}.before-${timeStamp(now)}`;
    const kept = existsSync(databaseFile);
    move(databaseFile, old);
    try {
      renameSync(next, databaseFile);
    } catch (error) {
      move(old, databaseFile);
      throw error;
    }

    say(`Restored: ${source}`);
    if (kept) say(`The old database is now ${old}. Delete it when everything works.`);
    say(
      "Start the server and log in again. An API key that was revoked after the backup works again: revoke it.",
    );
    if (!codesWork) {
      say(
        "WARNING: TOTP_ENC_KEY is not the one of this backup, so login codes do not work. Set the old one.",
      );
    }
  } finally {
    removeNext();
    lock.release();
  }
}

function lockStopped(file: string): ReturnType<typeof lockDatabase> {
  try {
    return lockDatabase(file, 0);
  } catch (error) {
    if (!(error instanceof DatabaseInUseError)) throw error;
    throw new CommandError(`The server is running with ${file}. Stop it first.`);
  }
}

function move(from: string, to: string): void {
  for (const part of PARTS) if (existsSync(from + part)) renameSync(from + part, to + part);
}

/** The backup as a new database. What is wrong with its content can be private, so the message does not say it. */
function load(source: string, next: string): DatabaseSync {
  const isDatabase = startOf(source) === "SQLite format 3\0";
  if (isDatabase) {
    copyFileSync(source, next);
    chmodSync(next, 0o600); // it has taken over the rights of the backup
  }
  const db = new DatabaseSync(next, { enableForeignKeyConstraints: true });
  try {
    if (!isDatabase) db.exec(`BEGIN;\n${readFileSync(source, "utf8")}\nCOMMIT;`);
    // An empty or foreign database would only get the tables of a new one.
    const names = tableNames(db);
    if (!names.includes("admin_user") || !names.includes("d1_migrations")) throw new Error();
    withoutState(db);
    return db;
  } catch {
    db.close();
    throw new CommandError(`${source} is not a backup of llm-hub, or it is damaged.`);
  }
}

function startOf(file: string): string {
  const start = Buffer.alloc(16);
  const open = openSync(file, "r");
  try {
    readSync(open, start);
  } finally {
    closeSync(open);
  }
  return start.toString("latin1");
}

function prepare(db: DatabaseSync, migrations: string): void {
  const fresh = new DatabaseSync(":memory:");
  try {
    migrate(db, migrations);
    migrate(fresh, migrations);
    if (!isSound(db) || shape(db) !== shape(fresh)) throw new Error("not the tables of llm-hub");
  } catch (error) {
    if (error instanceof NewerDatabaseError) throw new CommandError(error.message);
    throw new CommandError("The backup does not fit this version of llm-hub, or it is damaged.");
  } finally {
    fresh.close();
  }
}

/** Tables with their columns, indexes and everything else that a database can have. */
function shape(db: DatabaseSync): string {
  const objects = db
    .prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name <> ? ORDER BY type, name")
    .all(HUB_TABLE);
  const columns = tableNames(db).map((name) =>
    db
      .prepare('SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY name')
      .all(name),
  );
  return JSON.stringify([objects, columns]).toLowerCase();
}

/** Whether the server will be able to check the admin's login codes. */
async function fits(db: DatabaseSync, totpKey: string): Promise<boolean> {
  const secret = db.prepare("SELECT totp_secret_enc AS s FROM admin_user").get()?.s;
  if (typeof secret !== "string") return true; // no admin yet, or no second factor
  return webCrypto.aesGcmDecrypt(totpKey, secret).then(
    () => true,
    () => false,
  );
}
