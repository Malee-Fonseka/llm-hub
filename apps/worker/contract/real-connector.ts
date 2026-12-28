import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LeakWatch } from "../../../packages/protocol/test/log-leaks.js";

const main = fileURLToPath(new URL("../../connector/src/main.ts", import.meta.url).href);
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/** The connector's own program, as on the PC. */
export function startConnector(site: URL, token: string, ollama: string) {
  const address = new URL("/node/connect", site);
  address.protocol = "ws:";
  const settings: Record<string, string | undefined> = {
    SystemRoot: process.env.SystemRoot, // Windows needs it
    HUB_URL: address.href,
    NODE_TOKEN: token,
    NODE_ID: "contract-pc",
    OLLAMA_URL: ollama,
    LOG_LEVEL: "debug",
    HISTORY_FILE: "", // no file, and no page
    LOCAL_PORT: "",
  };
  const program = spawn(process.execPath, ["--import", tsx, main], {
    env: settings as NodeJS.ProcessEnv, // wrangler's types ask for the Worker's secrets in every environment
    stdio: ["ignore", "pipe", "pipe"],
  });
  const watch = new LeakWatch({ "node token": token });
  const lines: string[] = [];
  for (const input of [program.stdout, program.stderr]) {
    createInterface({ input }).on("line", (line) => {
      watch.see(line);
      lines.push(line);
    });
  }
  const ended = once(program, "close");
  return {
    /** How often the hub has let it in. */
    logins: () => lines.filter((line) => line.includes('"hub accepted hello"')).length,
    output: () => lines.join("\n"),
    async stop() {
      program.kill();
      await ended;
      if (watch.lines === 0) throw new Error("the connector's lines did not arrive");
      watch.check();
    },
  };
}
