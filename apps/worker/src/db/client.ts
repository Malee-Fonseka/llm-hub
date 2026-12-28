import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema.js";

export interface SqlResult {
  readonly results: unknown[];
  readonly meta: { readonly changes: number };
}

export interface SqlStatement {
  bind(...values: unknown[]): SqlStatement;
  run(): Promise<SqlResult>;
  all(): Promise<SqlResult>;
  /** Each row as an array. */
  raw(): Promise<unknown[][]>;
}

/** The methods of D1 that Drizzle calls. D1 has them; `apps/server` gives them to an SQLite file. */
export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  /** All statements or none. */
  batch(statements: SqlStatement[]): Promise<SqlResult[]>;
}

export type Db = DrizzleD1Database<typeof schema>;

/** The Drizzle client over the `DB` setting. */
export function dbFor(database: SqlDatabase): Db {
  // Safe: Drizzle's D1 driver calls nothing else.
  return drizzle(database as unknown as Parameters<typeof drizzle>[0], { schema });
}
