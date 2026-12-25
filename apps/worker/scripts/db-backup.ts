// `pnpm db:backup --remote|--local` (DATA_MODEL "Backups"): saves the database as one SQL file that
// can be restored. Prints table names and row counts, never content.

import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { backupDatabase } from "./backup.js";
import { wranglerOutput } from "./wrangler.js";

const [where, ...rest] = process.argv.slice(2);
if ((where !== "--remote" && where !== "--local") || rest.length > 0) {
  console.error("usage: pnpm db:backup --remote | --local");
  process.exit(1);
}

try {
  const { file, tables } = backupDatabase({
    database: "DB",
    name: "llm-hub",
    where,
    folder: fileURLToPath(new URL("../../../backups", import.meta.url)),
    now: new Date(),
  });
  for (const { name, rows } of tables) console.log(`${String(rows).padStart(8)}  ${name}`);
  console.log(`Saved and checked: ${file} (${String(Math.ceil(statSync(file).size / 1024))} KB)`);
  console.log("It holds your chats: keep it private. Sessions are left out on purpose.");
} catch (error) {
  const output = wranglerOutput(error).trim();
  const message = error instanceof Error ? error.message : String(error);
  console.error(`db:backup: no backup was made.\n${output === "" ? message : output}`);
  process.exit(1);
}
