import { and, lt, lte, or } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { PageCursor } from "../services/ports.js";

/**
 * The rows after `cursor` in a list ordered newest first by (at, id). The plain bound on `at` keeps
 * the index range small: without it a late page would read every newer row again.
 */
export const olderThan = (at: SQLiteColumn, id: SQLiteColumn, cursor: PageCursor) =>
  and(lte(at, cursor.at), or(lt(at, cursor.at), lt(id, cursor.id)));
