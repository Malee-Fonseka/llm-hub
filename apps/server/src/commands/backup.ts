import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { timeStamp } from "@llm-hub/worker/scripts/time-stamp";
import { CommandError, type CommandContext } from "./command.js";
import {
  countRows,
  flush,
  isSound,
  privateFile,
  withoutState,
  type TableCount,
} from "./content.js";

/**
 * Copies the database as it is at one moment, while the server goes on. The backup appears when it is complete and
 * checked, or not at all. SQLite copies page by page: the SQL text of `pnpm db:backup` needs too much memory here.
 */
export function backup(
  { databaseFile, backupFolder, say }: CommandContext,
  now = new Date(),
): string {
  if (!existsSync(databaseFile)) throw new CommandError(`There is no database at ${databaseFile}.`);
  mkdirSync(backupFolder, { recursive: true, mode: 0o700 });
  const file = join(backupFolder, `llm-hub-${timeStamp(now)}.db`);
  const partial = `${file}.partial`;
  let tables: TableCount[];
  try {
    privateFile(partial);
    copy(databaseFile, partial);
    tables = check(partial);
    flush(partial);
    renameSync(partial, file);
  } finally {
    for (const end of ["", "-journal"]) rmSync(partial + end, { force: true });
  }
  for (const { name, rows } of tables) say(`${String(rows).padStart(8)}  ${name}`);
  say(`Saved and checked: ${file} (${String(Math.ceil(statSync(file).size / 1024))} KB)`);
  say("It holds your chats: keep it private, and keep a copy on another machine.");
  say("The secrets are not in it. Without them, login codes and API keys do not work.");
  return file;
}

function copy(from: string, to: string): void {
  const db = new DatabaseSync(from, { readOnly: true, timeout: 5000 });
  try {
    db.prepare("VACUUM INTO ?").run(to);
  } finally {
    db.close();
  }
}

function check(file: string): TableCount[] {
  const db = new DatabaseSync(file);
  try {
    withoutState(db);
    if (!isSound(db)) throw new CommandError("The database is damaged. Restore an older backup.");
    return countRows(db);
  } finally {
    db.close();
  }
}
