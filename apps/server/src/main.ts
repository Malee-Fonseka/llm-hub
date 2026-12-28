// The entry of the container: `node dist/main.cjs`. The settings are environment variables (ARCHITECTURE §9).
import { dirname, join } from "node:path";
import { errorText, log } from "@llm-hub/worker/log";
import { InvalidEnvError } from "@llm-hub/worker/settings";
import { DatabaseInUseError } from "./db/lock.js";
import { Pages } from "./pages.js";
import { LlmHubServer } from "./server.js";
import { loadSettings } from "./settings.js";

/** What went wrong at the start, for whoever set it up. */
function reason(error: unknown): string {
  if (error instanceof InvalidEnvError) {
    return `Settings that cannot be used:\n${error.issues.map((issue) => `  - ${issue}\n`).join("")}`;
  }
  if (error instanceof DatabaseInUseError) return `${error.message}\n`;
  return `${errorText(error)}\n`;
}

// Whatever nobody has caught may have left things half done, and Node would print values of a query with it. Docker
// starts the container again.
process.on("uncaughtException", (error) => {
  log("error", "server.crashed", { errorName: error.name, error: errorText(error) });
  process.exit(1);
});

async function main(): Promise<void> {
  const settings = loadSettings(process.env);
  const beside = (name: string) => join(dirname(process.argv[1] ?? ""), name);
  const server = await LlmHubServer.start({
    settings,
    pages: new Pages(beside("web")),
    migrations: beside("migrations"),
  });
  const stop = () => void server.stop();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main().catch((error: unknown) => {
  process.stderr.write(`llm-hub did not start. ${reason(error)}`);
  process.exitCode = 1;
});
