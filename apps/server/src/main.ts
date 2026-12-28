// The entry of the container: `node dist/main.cjs` is the server, with a word after it a command. The settings are environment variables (ARCHITECTURE §9).
import { dirname, join } from "node:path";
import { errorText, log } from "@llm-hub/worker/log";
import { InvalidEnvError } from "@llm-hub/worker/settings";
import { adminCreate } from "./commands/admin-create.js";
import { backup } from "./commands/backup.js";
import { CommandError, type CommandContext } from "./commands/command.js";
import { restore } from "./commands/restore.js";
import { DatabaseInUseError } from "./db/lock.js";
import { Pages } from "./pages.js";
import { LlmHubServer } from "./server.js";
import { loadSettings, type ServerSettings } from "./settings.js";

const USAGE = `Without a command, the server starts. Commands:
  admin-create     create the admin; the server may run
  backup           save a copy of the database; the server may run
  restore <file>   put a backup in the place of the database; the server must be stopped
`;

const beside = (name: string) => join(dirname(process.argv[1] ?? ""), name);

/** What went wrong, for whoever set it up. */
function reason(error: unknown): string {
  if (error instanceof InvalidEnvError) {
    return `Settings that cannot be used:\n${error.issues.map((issue) => `  - ${issue}\n`).join("")}`;
  }
  if (error instanceof DatabaseInUseError || error instanceof CommandError) {
    return `${error.message}\n`;
  }
  return `${errorText(error)}\n`;
}

// Whatever nobody has caught may have left things half done, and Node would print values of a query with it. Docker
// starts the container again.
process.on("uncaughtException", (error) => {
  log("error", "server.crashed", { errorName: error.name, error: errorText(error) });
  process.exit(1);
});

async function serve(settings: ServerSettings): Promise<void> {
  const server = await LlmHubServer.start({
    settings,
    pages: new Pages(beside("web")),
    migrations: beside("migrations"),
  });
  const stop = () => void server.stop();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

async function run([command, ...rest]: readonly string[]): Promise<void> {
  const settings = loadSettings(process.env);
  if (command === undefined) return serve(settings);
  const context: CommandContext = {
    databaseFile: settings.DATABASE_FILE,
    backupFolder: settings.BACKUP_FOLDER,
    totpKey: settings.TOTP_ENC_KEY,
    migrations: beside("migrations"),
    say: (text) => process.stdout.write(`${text}\n`),
  };
  const [file] = rest;
  if (command === "admin-create" && file === undefined) return adminCreate(context);
  if (command === "backup" && file === undefined) return void backup(context);
  if (command === "restore" && file !== undefined && rest.length === 1)
    return restore(context, file);
  throw new CommandError(USAGE);
}

const args = process.argv.slice(2);
run(args).catch((error: unknown) => {
  const what = args.length === 0 ? "llm-hub did not start" : "Nothing was changed";
  process.stderr.write(`${what}. ${reason(error)}`);
  process.exitCode = 1;
});
