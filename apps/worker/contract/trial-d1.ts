import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runWrangler } from "../scripts/wrangler.js";

// A database called "trial" in wrangler's local D1, configured like the real one: without an id, and called by its
// binding. Each one has a folder of its own, so the
// development database is never touched.

/** Makes the folder with its wrangler configuration, and an empty database. */
export function trialSite(root: string, name: string, migrations?: string): string {
  const cwd = join(root, name);
  mkdirSync(cwd, { recursive: true });
  const database = {
    binding: "DB",
    database_name: "trial",
    ...(migrations === undefined ? {} : { migrations_dir: migrations }),
  };
  const config = { name: "trial", compatibility_date: "2026-01-01", d1_databases: [database] };
  writeFileSync(join(cwd, "wrangler.jsonc"), JSON.stringify(config));
  return cwd;
}

export const execute = (cwd: string, file: string): string =>
  runWrangler(["d1", "execute", "DB", "--local", "--file", file], cwd);

/** The rows of each statement. */
export function queryAll(cwd: string, statements: readonly string[]): unknown[] {
  const command = statements.join(";\n");
  const output = runWrangler(
    ["d1", "execute", "DB", "--local", "--json", "--command", command],
    cwd,
  );
  return (JSON.parse(output) as { results: unknown }[]).map((answer) => answer.results);
}

export const migrate = (cwd: string): string =>
  runWrangler(["d1", "migrations", "apply", "DB", "--local"], cwd);
