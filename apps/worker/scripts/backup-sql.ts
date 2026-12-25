// Builds a SQL file that D1 restores to exactly what was read (DATA_MODEL "Backups").
// `wrangler d1 export` is not used: it writes every row as one statement, D1 refuses those above
// 100 KB, and a chat message can be longer. A text with a NUL character breaks its file. With
// `--local` it also changes some texts (a written `\n`) and puts rows before those they refer to.

import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

/** D1's limit for one SQL statement. */
export const STATEMENT_MAX_BYTES = 100_000;
/** Longer texts are written in pieces of at most this size. */
const PIECE_MAX_BYTES = 20_000;
/** Neither read nor restored: a restore must not bring back a session that was logged out since. */
const WITHOUT_ROWS: ReadonlySet<string> = new Set(["sessions"]);

/** SQLite's own tables and D1's internal ones are left out: D1 makes them itself. */
export const SCHEMA_QUERY = `SELECT type, name, sql FROM sqlite_master
  WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_'
  ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`;

export type Rows = readonly Readonly<Record<string, unknown>>[];
/** Runs read-only statements and returns the rows of each one, in order. */
export type ReadDatabase = (statements: readonly string[]) => readonly Rows[];

export interface TableCount {
  readonly name: string;
  readonly rows: number;
}

export interface Backup {
  readonly sql: string;
  readonly tables: readonly TableCount[];
}

interface Table {
  readonly name: string;
  readonly sql: string;
  readonly columns: readonly string[];
  readonly keys: readonly string[];
}

/** Throws unless the result restores to the same tables, indexes and rows. */
export function buildBackup(read: ReadDatabase): Backup {
  const schema = read([SCHEMA_QUERY])[0] ?? [];
  const tables = parentsFirst(schema);
  if (tables.length === 0) throw new Error("the database has no tables");

  const filled = tables.filter((table) => !WITHOUT_ROWS.has(table.name));
  const found = read(filled.map(rowsQuery));
  const rowsByTable = new Map(filled.map((table, i) => [table.name, found[i] ?? []]));
  const rowsOf = (table: Table): Rows => rowsByTable.get(table.name) ?? [];

  const statements = [
    "PRAGMA defer_foreign_keys=TRUE;",
    ...tables.map((table) => `${table.sql};`),
    ...tables.flatMap((table) => rowsOf(table).flatMap((row) => rowStatements(table, row))),
    ...schema.filter((object) => object.type !== "table").map((object) => `${String(object.sql)};`),
  ];
  const longest = statements.reduce((max, s) => Math.max(max, Buffer.byteLength(s)), 0);
  if (longest > STATEMENT_MAX_BYTES) {
    throw new Error(`a statement of ${String(longest)} bytes is too long for D1`);
  }
  const sql = `${statements.join("\n")}\n`;
  verify(sql, schema, tables, rowsOf);
  return { sql, tables: tables.map((t) => ({ name: t.name, rows: rowsOf(t).length })) };
}

/** Loads the text with references checked, and reads it back with the queries used on the original. */
function verify(
  sql: string,
  schema: Rows,
  tables: readonly Table[],
  rowsOf: (table: Table) => Rows,
): void {
  const restored = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  try {
    restored.exec(sql);
    const read = readerOf(restored);
    if (!isDeepStrictEqual(plain(read([SCHEMA_QUERY])[0]), plain(schema))) {
      throw new Error("the backup does not have the same tables as the database");
    }
    for (const table of tables) {
      if (!isDeepStrictEqual(plain(read([rowsQuery(table)])[0]), plain(rowsOf(table)))) {
        throw new Error(`the backup of table ${table.name} differs from the database`);
      }
    }
  } finally {
    restored.close();
  }
}

export function readerOf(db: DatabaseSync): ReadDatabase {
  return (statements) => statements.map((statement) => db.prepare(statement).all());
}

/** node:sqlite makes rows without a prototype, JSON.parse makes them with one. */
function plain(rows: Rows = []): Rows {
  return rows.map((row) => ({ ...row }));
}

/** The tables, every one after those that it refers to. */
function parentsFirst(schema: Rows): Table[] {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    const sqlOf = new Map(
      schema.filter((o) => o.type === "table").map((o) => [String(o.name), String(o.sql)]),
    );
    const ordered: Table[] = [];
    const visited = new Set<string>();
    const visit = (name: string): void => {
      const sql = sqlOf.get(name);
      if (sql === undefined || visited.has(name)) return;
      visited.add(name);
      db.exec(sql);
      for (const reference of db.prepare(`PRAGMA foreign_key_list(${quoted(name)})`).all()) {
        visit(String(reference.table));
      }
      const columns = db.prepare(`PRAGMA table_info(${quoted(name)})`).all();
      ordered.push({
        name,
        sql,
        columns: columns.map((column) => String(column.name)),
        keys: columns.filter((column) => column.pk !== 0).map((column) => String(column.name)),
      });
    };
    for (const name of sqlOf.keys()) visit(name);
    return ordered;
  } finally {
    db.close();
  }
}

/**
 * Every value as text, so that nothing changes on its way through JSON: a text with `t` before it,
 * anything else as the SQL that SQLite itself writes for it.
 */
function rowsQuery({ name, columns }: Table): string {
  const cells = columns.map((column) => {
    const c = quoted(column);
    return `iif(typeof(${c})='text','t'||${c},quote(${c})) AS ${c}`;
  });
  return `SELECT ${cells.join(",")} FROM ${quoted(name)} ORDER BY rowid`;
}

function rowStatements({ name, columns, keys }: Table, row: Rows[number]): string[] {
  const cell = (column: string): string => {
    const value = row[column];
    if (typeof value !== "string") throw new Error(`table ${name}: unreadable ${column}`);
    return value;
  };
  const sqlOf = (value: string) => (value.startsWith("t") ? literal(value.slice(1)) : value);
  const where = keys.map((key) => `${quoted(key)}=${sqlOf(cell(key))}`).join(" AND ");

  const appends: string[] = [];
  const values = columns.map((column) => {
    const value = cell(column);
    if (!value.startsWith("t")) return value;
    const [first = "", ...rest] = pieces(value.slice(1));
    if (rest.length > 0 && where === "") {
      throw new Error(`table ${name} has a long text but no primary key`);
    }
    const c = quoted(column);
    for (const piece of rest) {
      appends.push(`UPDATE ${quoted(name)} SET ${c}=${c}||${literal(piece)} WHERE ${where};`);
    }
    return literal(first);
  });
  return [
    `INSERT INTO ${quoted(name)} (${columns.map(quoted).join(",")}) VALUES (${values.join(",")});`,
    ...appends,
  ];
}

/** Splits between characters, never inside one. */
function pieces(text: string): string[] {
  if (literalBytes(text) <= PIECE_MAX_BYTES) return [text];
  const result: string[] = [];
  let piece = "";
  let bytes = 0;
  for (const character of text) {
    const size = literalBytes(character);
    if (bytes + size > PIECE_MAX_BYTES) {
      result.push(piece);
      piece = "";
      bytes = 0;
    }
    piece += character;
    bytes += size;
  }
  result.push(piece);
  return result;
}

/** Bytes of a text inside quotes, where every ' is written twice. */
function literalBytes(text: string): number {
  return Buffer.byteLength(text) + (text.split("'").length - 1);
}

function literal(text: string): string {
  // SQL text ends at a NUL character, so such a text is written as its bytes.
  if (text.includes("\0")) return `CAST(X'${Buffer.from(text).toString("hex")}' AS TEXT)`;
  return `'${text.replaceAll("'", "''")}'`;
}

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
