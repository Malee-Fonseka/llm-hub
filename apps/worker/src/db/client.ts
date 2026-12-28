import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema.js";

/** A database with the methods of D1 that Drizzle calls. */
export type SqlDatabase = Parameters<typeof drizzle>[0];

export type Db = DrizzleD1Database<typeof schema>;

/** The Drizzle client over the `DB` setting. */
export function dbFor(d1: SqlDatabase): Db {
  return drizzle(d1, { schema });
}
