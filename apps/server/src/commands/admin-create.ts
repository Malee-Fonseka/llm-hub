import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ADMIN_ID_QUERY } from "@llm-hub/worker/lib/admin-bootstrap";
import { adminInsert, askForAdmin, tellCreated } from "@llm-hub/worker/scripts/admin-questions";
import { Input } from "@llm-hub/worker/scripts/input";
import { CommandError, type CommandContext } from "./command.js";

const NO_DATABASE = "There is no database yet. Start the server first: it makes one.";

/** Creates the only admin, next to a running server. It never makes a database: that could be in the wrong place. */
export async function adminCreate({ databaseFile, say }: CommandContext): Promise<void> {
  if (!existsSync(databaseFile)) throw new CommandError(NO_DATABASE);
  const db = new DatabaseSync(databaseFile, { timeout: 5000 });
  try {
    const table = "SELECT 1 FROM sqlite_master WHERE name = 'admin_user'";
    if (db.prepare(table).get() === undefined) throw new CommandError(NO_DATABASE);
    const exists = "An admin already exists; nothing changed.";
    if (db.prepare(ADMIN_ID_QUERY).get() !== undefined) {
      say(exists);
      return;
    }
    const input = new Input();
    const answers = await askForAdmin(input).catch((error: unknown) => {
      throw new CommandError(error instanceof Error ? error.message : String(error));
    });
    const { id, sql } = await adminInsert(answers);
    db.exec(sql);
    if (db.prepare(ADMIN_ID_QUERY).get()?.id === id) tellCreated(answers, input, say);
    else say(exists);
  } finally {
    db.close();
  }
}
