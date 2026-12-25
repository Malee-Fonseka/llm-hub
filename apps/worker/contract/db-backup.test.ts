import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildBackup,
  type ReadDatabase,
  readerOf,
  STATEMENT_MAX_BYTES,
} from "../scripts/backup-sql.js";
import { backupDatabase, backupName } from "../scripts/backup.js";
import { execute, queryAll, trialSite } from "./trial-d1.js";

const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

function database(sql: string, checkReferences = true): DatabaseSync {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: checkReferences });
  db.exec(sql);
  return db;
}
const backupOf = (sql: string, checkReferences = true) =>
  buildBackup(readerOf(database(sql, checkReferences)));

// "child" sorts before "parent", and refers to it.
const FAMILY = `CREATE TABLE parent (id text PRIMARY KEY, name text);
CREATE TABLE child (id text PRIMARY KEY, parent_id text REFERENCES parent(id), body text);
CREATE UNIQUE INDEX parent_name ON parent (name);
INSERT INTO parent VALUES('p1','P');`;

describe("buildBackup", () => {
  it("puts parents before the rows that refer to them, and indexes last", () => {
    const { sql, tables } = backupOf(`${FAMILY} INSERT INTO child VALUES('c1','p1','hello');`);
    const db = database(sql);
    expect(db.prepare("SELECT * FROM child").all()).toEqual([
      { id: "c1", parent_id: "p1", body: "hello" },
    ]);
    expect(() => {
      db.exec("INSERT INTO parent VALUES ('p2','P')");
    }).toThrow("UNIQUE");
    expect(tables).toEqual([
      { name: "parent", rows: 1 },
      { name: "child", rows: 1 },
    ]);
  });

  it("writes a long text in statements that D1 accepts, without changing it", () => {
    const long = `${"it's 👋🏽 नमस्कारा\r\n".repeat(9000)}end`;
    const { sql } = backupOf(
      `CREATE TABLE m (id text PRIMARY KEY, a text, b text); INSERT INTO m VALUES('x',${text(long)},${text(long)}),('y','short',NULL);`,
    );
    const statements = sql.split(/;\n/).map((statement) => Buffer.byteLength(statement));
    expect(Math.max(...statements)).toBeLessThan(STATEMENT_MAX_BYTES);
    expect(database(sql).prepare("SELECT a, b FROM m ORDER BY id").all()).toEqual([
      { a: long, b: long },
      { a: "short", b: null },
    ]);
  });

  it("keeps every kind of value exactly", () => {
    const { sql } = backupOf(
      `CREATE TABLE v (id integer PRIMARY KEY, a, b real, c blob);
       INSERT INTO v VALUES (1, 9007199254740993, 0.1, X'00ff'), (2, 1.0, -2.5e-9, NULL),
         (3, '', 1e21, X''), (4, 'null' || char(0) || 'after', 1, NULL);`,
    );
    const kinds = "SELECT id, typeof(a) t, hex(CAST(a AS text)) a, b, hex(c) c FROM v ORDER BY id";
    const hex = (value: string) => Buffer.from(value).toString("hex").toUpperCase();
    expect(database(sql).prepare(kinds).all()).toEqual([
      { id: 1, t: "integer", a: hex("9007199254740993"), b: 0.1, c: "00FF" },
      { id: 2, t: "real", a: hex("1.0"), b: -2.5e-9, c: "" },
      { id: 3, t: "text", a: "", b: 1e21, c: "" },
      { id: 4, t: "text", a: hex("null\0after"), b: 1, c: "" },
    ]);
  });

  it("leaves out the sessions, but keeps their table", () => {
    const { sql, tables } = backupOf(
      "CREATE TABLE sessions (id text PRIMARY KEY); INSERT INTO sessions VALUES('session-hash');",
    );
    expect(sql).not.toContain("session-hash");
    expect(tables).toEqual([{ name: "sessions", rows: 0 }]);
    expect(database(sql).prepare("SELECT count(*) n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("refuses an empty database, and rows that refer to nothing", () => {
    expect(() => backupOf("")).toThrow("no tables");
    const orphan = `${FAMILY} INSERT INTO child VALUES('c1','gone','hello');`;
    expect(() => backupOf(orphan, false)).toThrow("FOREIGN KEY");
  });

  it("refuses a result that does not read back the same", () => {
    // Two rows with one key cannot both be restored.
    const read = readerOf(database(FAMILY));
    const twice: ReadDatabase = (statements) =>
      read(statements).map((rows, i) =>
        statements[i]?.includes('FROM "parent"') === true ? [...rows, ...rows] : rows,
      );
    expect(() => buildBackup(twice)).toThrow("UNIQUE");
    const wrongKind: ReadDatabase = (statements) =>
      read(statements).map((rows) =>
        rows.map((row) => ("name" in row && "id" in row ? { ...row, name: "007" } : row)),
      );
    expect(() => buildBackup(wrongKind)).toThrow("table parent differs");
  });

  it("refuses a long text in a table without a primary key", () => {
    const sql = `CREATE TABLE t (a text); INSERT INTO t VALUES('${"x".repeat(50_000)}');`;
    expect(() => backupOf(sql)).toThrow("no primary key");
  });
});

describe("backupDatabase", () => {
  const root = mkdtempSync(join(tmpdir(), "llm-hub-backup-test-"));
  const folder = join(root, "backups");
  const now = new Date(2026, 11, 21, 9, 5, 7);
  const id = (n: number) => `0193b7f2-6c1e-7a3b-8c4d-${String(n).padStart(12, "0")}`;
  const long = `'; DROP TABLE messages; --\n\\n "🙂" ${"नमस्कारा ".repeat(6000)}`;

  const site = (name: string) => trialSite(root, name);
  const query = (cwd: string, sql: string) => queryAll(cwd, [sql])[0];

  let original = "";
  beforeAll(() => {
    original = site("original");
    const migrations = fileURLToPath(new URL("../migrations", import.meta.url).href);
    const seed = [
      ...readdirSync(migrations)
        .filter((name) => name.endsWith(".sql"))
        .sort()
        .map((name) => readFileSync(join(migrations, name), "utf8")),
      `INSERT INTO presets (id,name,model,params,created_at,updated_at) VALUES (${text(id(1))},'P','m','{}',1,1);`,
      `INSERT INTO conversations (id,title,model,preset_id,created_at,updated_at) VALUES (${text(id(2))},${text("It's; “quoted”")},'m',${text(id(1))},1,1);`,
      `INSERT INTO messages (id,conversation_id,role,content,status,created_at) VALUES (${text(id(3))},${text(id(2))},'user',${text(long.slice(0, 20_000))},'complete',1);`,
      // The app stores texts that no single statement could hold.
      ...[20_000, 40_000].map(
        (from) =>
          `UPDATE messages SET content = content || ${text(long.slice(from, from + 20_000))};`,
      ),
    ];
    writeFileSync(join(root, "seed.sql"), seed.join("\n"));
    execute(original, join(root, "seed.sql"));
  }, 60_000);
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("makes a file that D1 restores into an empty database", { timeout: 60_000 }, () => {
    const { file, tables } = backupDatabase({
      database: "DB",
      name: "trial",
      where: "--local",
      folder,
      now,
      cwd: original,
    });
    expect(readdirSync(folder)).toEqual(["trial-local-2026-12-21-090507.sql"]);
    expect(tables).toContainEqual({ name: "messages", rows: 1 });

    const copy = site("copy");
    execute(copy, file);
    expect(
      query(
        copy,
        "SELECT p.name, c.title, m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN presets p ON p.id = c.preset_id",
      ),
    ).toEqual([{ name: "P", title: "It's; “quoted”", content: long }]);
    const schema = "SELECT name FROM sqlite_master WHERE name NOT LIKE '%sqlite%' ORDER BY name";
    expect(query(copy, schema)).toEqual(query(original, schema));
  });

  it("leaves nothing behind when D1 cannot be read", { timeout: 30_000 }, () => {
    const nowhere = join(root, "nothing-here");
    expect(() =>
      backupDatabase({
        database: "unknown",
        name: "unknown",
        where: "--local",
        folder: nowhere,
        now,
        cwd: original,
      }),
    ).toThrow();
    expect(existsSync(nowhere)).toBe(false);
  });

  it("names the file by place and time", () => {
    expect(backupName("llm-hub", "--remote", now)).toBe("llm-hub-2026-12-21-090507.sql");
  });
});
