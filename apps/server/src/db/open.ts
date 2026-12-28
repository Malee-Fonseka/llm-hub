import { chmodSync, closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "./migrate.js";

export interface DatabaseOptions {
  readonly file: string;
  /** The folder with the `.sql` files. */
  readonly migrations: string;
  /** How long to wait while another program writes, such as an admin command. Everything waits with it. */
  readonly lockWaitMs?: number;
}

/** Opens the database, makes it if it does not exist, and brings its tables up to date. */
export function openDatabase({
  file,
  migrations,
  lockWaitMs = 5000,
}: DatabaseOptions): DatabaseSync {
  // Chats and hashes: for this user only. SQLite gives its two extra files the same rights.
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);

  const db = new DatabaseSync(file, { timeout: lockWaitMs, enableForeignKeyConstraints: true });
  try {
    // FULL: a write is on the disk before it counts. With NORMAL, a power cut could bring back a key
    // that was just revoked. Temporary data in memory: a container's file system can be read-only.
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA temp_store = MEMORY");
    migrate(db, migrations);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
