import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backupDatabase } from "../scripts/backup.js";
import { execute, migrate, queryAll, trialSite } from "./trial-d1.js";

// A migration that removes something, on a database with rows in every table (task 9.9).

const SOURCE = fileURLToPath(new URL("../migrations", import.meta.url).href);

/** One row in each table of version 1. */
const ROWS: Readonly<Record<string, string>> = {
  admin_user: "(id,username,password_hash,created_at,updated_at) VALUES ('u','owner','x',1,1)",
  sessions:
    "(id_hash,user_id,created_at,expires_at,last_seen_at,mfa_passed) VALUES ('s','u',1,2,1,1)",
  recovery_codes: "(id,user_id,code_hash) VALUES ('r','u','h')",
  login_attempts: "(id,at,ip,success,stage) VALUES ('l',1,'ip',0,'password')",
  audit_log: "(id,at,action) VALUES ('e',1,'app.archive')",
  applications:
    "(id,name,description,created_at,updated_at,archived_at) VALUES ('a','Old','text',1,2,3),('b','New',NULL,4,5,NULL)",
  api_keys:
    "(id,app_id,name,key_id,secret_hmac,last4,created_at) VALUES ('k','a','laptop','kid','h','1234',1)",
  key_usage_monthly: "VALUES ('k','2026-12',5,500)",
  models: "(name,installed,updated_at) VALUES ('m:1b',1,1)",
  model_aliases: "VALUES ('chat-default','m:1b',1)",
  request_logs:
    "(id,at,source,app_id,requested_model,stream,status,http_status) VALUES ('q',1,'playground','a','m:1b',0,'ok',200)",
  presets: "(id,name,model,created_at,updated_at) VALUES ('p','P','m:1b',1,1)",
  conversations: "(id,title,model,preset_id,created_at,updated_at) VALUES ('c','T','m:1b','p',1,1)",
  messages:
    "(id,conversation_id,role,content,status,created_at) VALUES ('t','c','user','Hi','complete',1)",
  node_metrics: "(at,loaded_models) VALUES (1,'[]')",
};
const KEPT = Object.keys(ROWS).filter((table) => table !== "node_metrics");

describe("0004, which drops node_metrics and applications.archived_at", () => {
  const root = mkdtempSync(join(tmpdir(), "llm-hub-migration-test-"));
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A folder with the migrations up to and including this number. */
  function migrationsUpTo(last: string): string {
    const folder = join(root, `until-${last}`);
    mkdirSync(folder);
    for (const name of readdirSync(SOURCE)) {
      if (name.endsWith(".sql") && name.slice(0, 4) <= last) {
        copyFileSync(join(SOURCE, name), join(folder, name));
      }
    }
    return folder;
  }
  const rowsOf = (cwd: string) => {
    const results = queryAll(
      cwd,
      KEPT.map((table) => `SELECT * FROM ${table}`),
    );
    return Object.fromEntries(KEPT.map((table, i) => [table, results[i]]));
  };

  let live = "";
  let backup = "";
  let after = "";
  let expected: Record<string, unknown> = {};

  beforeAll(() => {
    live = trialSite(root, "live", migrationsUpTo("0003"));
    migrate(live);
    const seed = Object.entries(ROWS).map(([table, row]) => `INSERT INTO ${table} ${row};`);
    writeFileSync(join(root, "seed.sql"), seed.join("\n"));
    execute(live, join(root, "seed.sql"));

    const before = rowsOf(live);
    for (const table of KEPT) expect(before[table], table).not.toEqual([]);
    const applications = (before.applications as Record<string, unknown>[]).map((row) => {
      const rest = { ...row };
      delete rest.archived_at;
      return rest;
    });
    expected = { ...before, applications };

    const options = {
      database: "DB",
      name: "trial",
      where: "--local",
      now: new Date(),
      cwd: live,
    } as const;
    backup = backupDatabase({ ...options, folder: join(root, "backups") }).file;
    after = migrationsUpTo("0004");
  }, 90_000);

  const leftovers = (cwd: string) =>
    queryAll(cwd, [
      "SELECT name FROM sqlite_master WHERE name = 'node_metrics'",
      "SELECT name FROM pragma_table_info('applications') WHERE name = 'archived_at'",
      "PRAGMA foreign_key_check",
    ]);

  it("keeps every other row of a database in use", { timeout: 60_000 }, () => {
    trialSite(root, "live", after); // the same database, with the new migration
    migrate(live);
    expect(rowsOf(live)).toEqual(expected);
    expect(leftovers(live)).toEqual([[], [], []]);
  });

  it("works on an older backup that was restored", { timeout: 60_000 }, () => {
    const restored = trialSite(root, "restored", after);
    execute(restored, backup);
    migrate(restored);
    expect(rowsOf(restored)).toEqual({ ...expected, sessions: [] }); // never in a backup
    expect(leftovers(restored)).toEqual([[], [], []]);
  });
});
