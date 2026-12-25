import { env } from "cloudflare:workers";
import { dbFor, type Db } from "../src/db/client.js";

export const db = (): Db => dbFor(env.DB);

async function empty(tables: readonly string[]): Promise<void> {
  await env.DB.batch(tables.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

/** Empties the tables of task 2.1 (children first). */
export const resetAuthTables = (): Promise<void> =>
  empty(["recovery_codes", "sessions", "login_attempts", "audit_log", "admin_user"]);

/** Empties the tables of tasks 3.1 and 4.3 (children first). */
export const resetServingTables = (): Promise<void> =>
  empty([
    "request_logs",
    "key_usage_monthly",
    "api_keys",
    "applications",
    "model_aliases",
    "models",
  ]);

/** Empties the tables of task 6.1 (children first). */
export const resetChatTables = (): Promise<void> => empty(["messages", "conversations", "presets"]);
