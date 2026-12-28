import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { dbFor } from "@llm-hub/worker/db/client";
import { applications } from "@llm-hub/worker/db/schema";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildBackup, readerOf } from "../../worker/scripts/backup-sql.js";
import { NewerDatabaseError } from "../src/db/migrate.js";
import { openDatabase } from "../src/db/open.js";
import { sqlDatabase } from "../src/db/sqlite-d1.js";

const MIGRATIONS = fileURLToPath(new URL("../../worker/migrations", import.meta.url).href);
const NAMES = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));

const root = mkdtempSync(join(tmpdir(), "llm-hub-server-test-"));
const opened: DatabaseSync[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let count = 0;
const newPath = () => join(root, String(++count));
function open(file: string, migrations = MIGRATIONS, lockWaitMs = 50): DatabaseSync {
  const db = openDatabase({ file, migrations, lockWaitMs });
  opened.push(db);
  return db;
}
/** A folder with these migrations of the project, and others. */
function folderWith(names: readonly string[], more: Record<string, string> = {}): string {
  const folder = newPath();
  mkdirSync(folder);
  for (const name of names) copyFileSync(join(MIGRATIONS, name), join(folder, name));
  for (const [name, sql] of Object.entries(more)) writeFileSync(join(folder, name), sql);
  return folder;
}
const all = (db: DatabaseSync, sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));
const appliedIn = (db: DatabaseSync) =>
  all(db, "SELECT name FROM d1_migrations ORDER BY id").map((row) => row.name);
const addApp = (db: DatabaseSync, id: string) => {
  db.prepare("INSERT INTO applications (id,name,created_at,updated_at) VALUES (?,?,1,1)").run(
    id,
    id,
  );
};

describe("the statements of D1 on SQLite", () => {
  function table(columns: string) {
    const db = open(newPath());
    db.exec(`CREATE TABLE t (${columns})`);
    return { db, d1: sqlDatabase(db) };
  }

  it("stores true and false as 1 and 0, and refuses what D1 refuses", async () => {
    const { db, d1 } = table("a, b, c, d");
    const insert = d1.prepare("INSERT INTO t VALUES (?, ?, ?, ?)");
    await insert.bind(true, false, null, "TEXT").run();
    expect(all(db, "SELECT * FROM t")).toEqual([{ a: 1, b: 0, c: null, d: "TEXT" }]);
    for (const value of [undefined, {}, () => 1]) {
      await expect(insert.bind(value, 2, 3, 4).run()).rejects.toThrow("cannot store");
      await expect(insert.bind(1, 2, 3, value).raw()).rejects.toThrow("cannot store");
    }
    expect(all(db, "SELECT * FROM t")).toHaveLength(1);
  });

  it("counts the changed rows, also when they are returned", async () => {
    const { d1 } = table("a");
    const changes = async (sql: string) => (await d1.prepare(sql).run()).meta.changes;
    expect(await changes("INSERT INTO t VALUES (1), (2), (3)")).toBe(3);
    expect(await changes("SELECT * FROM t")).toBe(0);
    expect(await changes("UPDATE t SET a = 5 WHERE a > 1 RETURNING a")).toBe(2);
    expect(await changes("DELETE FROM t WHERE a = 9")).toBe(0);
  });

  it("keeps two columns of the same name apart in arrays", async () => {
    const { d1 } = table("a");
    expect(await d1.prepare("SELECT 1 AS id, 2 AS id").raw()).toEqual([[1, 2]]);
  });

  it("does everything in a batch or nothing", async () => {
    const { db, d1 } = table("a UNIQUE");
    const insert = (a: number) => d1.prepare("INSERT INTO t VALUES (?)").bind(a);
    const results = await d1.batch([insert(1), d1.prepare("SELECT a FROM t")]);
    expect(results[1]?.results).toEqual([{ a: 1 }]);
    await expect(d1.batch([insert(2), insert(1)])).rejects.toThrow("UNIQUE constraint failed");
    expect(all(db, "SELECT a FROM t")).toEqual([{ a: 1 }]);
    await d1.batch([insert(3)]);
  });

  it("names the real error when the disk is full, and works on", async () => {
    const { db, d1 } = table("a");
    const insert = (length: number) =>
      d1.prepare("INSERT INTO t VALUES (?)").bind("x".repeat(length));
    await insert(10).run();
    const { page_count: pages } = db.prepare("PRAGMA page_count").get() ?? {};
    db.exec(`PRAGMA max_page_count = ${String(pages)}`); // to SQLite, the same as a full disk
    await expect(d1.batch([insert(20), insert(50_000)])).rejects.toThrow("disk is full");
    await expect(insert(50_000).run()).rejects.toThrow("disk is full");
    expect(all(db, "SELECT length(a) AS n FROM t")).toEqual([{ n: 10 }]);
    db.exec("PRAGMA max_page_count = 100000"); // somebody made room
    await d1.batch([insert(50_000)]);
    expect(all(db, "SELECT count(*) AS n FROM t")).toEqual([{ n: 2 }]);
  });
});

describe("migrations", () => {
  it("run once, in order, and the data stays", async () => {
    const file = newPath();
    const first = open(file);
    expect(appliedIn(first)).toEqual(NAMES);
    addApp(first, "a");
    first.close();

    const second = open(file);
    expect(appliedIn(second)).toEqual(NAMES);
    const rows = await dbFor(sqlDatabase(second)).select().from(applications);
    expect(rows.map((row) => row.name)).toEqual(["a"]);
  });

  it("change the tables of a database in use", () => {
    const file = newPath();
    const old = open(file, folderWith(NAMES.slice(0, 4)));
    addApp(old, "a");
    old.exec(`UPDATE applications SET archived_at = 5;
      INSERT INTO node_metrics (at, loaded_models) VALUES (1, '[]');
      INSERT INTO api_keys (id,app_id,name,key_id,secret_hmac,last4,created_at) VALUES ('k','a','laptop','i','h','1234',1)`);
    old.close();

    const now = open(file);
    expect(appliedIn(now)).toEqual(NAMES);
    expect(all(now, "SELECT * FROM applications")).toEqual([
      { id: "a", name: "a", description: null, created_at: 1, updated_at: 1 },
    ]);
    expect(all(now, "SELECT id FROM api_keys")).toEqual([{ id: "k" }]);
    expect(all(now, "PRAGMA foreign_key_check")).toEqual([]);
  });

  it("leave nothing of a file that fails, and go on when it is corrected", () => {
    const file = newPath();
    const next = "CREATE TABLE next (a);";
    const broken = folderWith(NAMES, {
      "9000_next.sql": `${next} INSERT INTO nowhere VALUES (1);`,
    });
    expect(() => open(file, broken)).toThrow("migration 9000_next.sql failed");

    const before = open(file);
    expect(appliedIn(before)).toEqual(NAMES);
    expect(all(before, "SELECT name FROM sqlite_master WHERE name = 'next'")).toEqual([]);
    before.close();
    expect(appliedIn(open(file, folderWith(NAMES, { "9000_next.sql": next })))).toEqual([
      ...NAMES,
      "9000_next.sql",
    ]);
  });

  it("refuse the database of a newer version, and leave it alone", () => {
    const file = newPath();
    const newer = folderWith(NAMES, { "9000_next.sql": "CREATE TABLE next (a);" });
    addApp(open(file, newer), "a");
    expect(() => open(file)).toThrow(NewerDatabaseError);
    expect(() => open(file)).toThrow("9000_next.sql");
    expect(all(open(file, newer), "SELECT id FROM applications")).toEqual([{ id: "a" }]);
  });

  it("refuse a folder without files", () => {
    expect(() => open(newPath(), folderWith([]))).toThrow("no migrations");
  });

  it("know what a backup already has", () => {
    // The table of `wrangler d1 migrations apply` has the same name and columns.
    const site = open(newPath(), folderWith(NAMES.slice(0, 4)));
    addApp(site, "a");
    const file = newPath();
    const restored = new DatabaseSync(file);
    restored.exec(buildBackup(readerOf(site)).sql);
    restored.close();

    const db = open(file);
    expect(appliedIn(db)).toEqual(NAMES);
    expect(all(db, "SELECT id FROM applications")).toEqual([{ id: "a" }]);
  });
});

describe("the file", () => {
  it("has the settings that keep the data safe", () => {
    const db = open(newPath());
    const value = (name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];
    expect(value("journal_mode")).toBe("wal");
    expect(value("synchronous")).toBe(2); // FULL
    expect(() => {
      db.exec("INSERT INTO recovery_codes (id,user_id,code_hash) VALUES ('r','nobody','h')");
    }).toThrow("FOREIGN KEY constraint failed");
  });

  it.skipIf(process.platform === "win32")("can be read by its own user only", () => {
    const file = newPath();
    writeFileSync(file, "", { mode: 0o644 }); // as a copied one can be
    addApp(open(file), "a");
    for (const end of ["", "-wal", "-shm"]) expect(statSync(file + end).mode & 0o777).toBe(0o600);
  });

  it("waits for another program, then says that the database is locked", async () => {
    const file = newPath();
    const [server, command] = [open(file), open(file)];
    const insert = sqlDatabase(server).prepare(
      "INSERT INTO login_attempts (id,at,ip,success,stage) VALUES ('l',1,'i',0,'password')",
    );
    command.exec("BEGIN IMMEDIATE");
    addApp(command, "a");
    await expect(insert.run()).rejects.toThrow("database is locked");
    expect(all(server, "SELECT id FROM applications")).toEqual([]); // reading goes on
    command.exec("COMMIT");
    await insert.run();
    expect(all(server, "SELECT id FROM applications")).toEqual([{ id: "a" }]);
  });

  it("must be a database", () => {
    const file = newPath();
    writeFileSync(file, "something else, that is not a database at all".repeat(50));
    expect(() => open(file)).toThrow("not a database");
  });
});
