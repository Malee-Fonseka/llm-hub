import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema.js";

export type Db = DrizzleD1Database<typeof schema>;

/** The Drizzle client over the `DB` binding: the one place that knows the database is D1. */
export function dbFor(d1: D1Database): Db {
  return drizzle(d1, { schema });
}
