import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildBackup, type ReadDatabase, type TableCount } from "./backup-sql.js";
import { runWrangler } from "./wrangler.js";

export interface BackupOptions {
  /** The binding in wrangler.jsonc. */
  readonly database: string;
  /** How the file name starts. */
  readonly name: string;
  readonly where: "--local" | "--remote";
  readonly folder: string;
  readonly now: Date;
  /** Folder with the wrangler configuration; default: the current one. */
  readonly cwd?: string;
}

export interface BackupFile {
  readonly file: string;
  readonly tables: readonly TableCount[];
}

const queryOutput = z.array(
  z.object({ success: z.literal(true), results: z.array(z.record(z.string(), z.unknown())) }),
);

/** Only reads the database. The backup file appears once it is complete and checked, or not at all. */
export function backupDatabase({
  database,
  name,
  where,
  folder,
  now,
  cwd,
}: BackupOptions): BackupFile {
  const read: ReadDatabase = (statements) => {
    const command = statements.join(";\n");
    const output = runWrangler(
      ["d1", "execute", database, where, "--json", "--command", command],
      cwd,
    );
    const results = queryOutput.parse(JSON.parse(output)).map((result) => result.results);
    if (results.length !== statements.length) throw new Error("D1 did not answer every query");
    return results;
  };
  const { sql, tables } = buildBackup(read);

  mkdirSync(folder, { recursive: true });
  const file = join(folder, backupName(name, where, now));
  try {
    writeFileSync(`${file}.partial`, sql, { mode: 0o600 });
    renameSync(`${file}.partial`, file);
  } finally {
    rmSync(`${file}.partial`, { force: true });
  }
  return { file, tables };
}

/** `llm-hub-2026-12-21-143205.sql` in the PC's own time, so that names sort by age. */
export function backupName(name: string, where: "--local" | "--remote", now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = [String(now.getFullYear()), two(now.getMonth() + 1), two(now.getDate())].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join("");
  return `${name}${where === "--local" ? "-local" : ""}-${day}-${time}.sql`;
}
