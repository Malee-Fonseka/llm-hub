// Connector entry point: `pnpm dev:connector` (tsx) or `node dist/main.cjs` (Docker, task 1.8).
import { dirname, join } from "node:path";
import { loadConfig } from "./config.js";
import { startConnector } from "./connector.js";
import { createLogger } from "./log.js";

const loaded = loadConfig(process.env);
if (!loaded.ok) {
  process.stderr.write(
    `Invalid connector configuration (see docs/reference/configuration.md §3):\n${loaded.problems
      .map((problem) => `  - ${problem}\n`)
      .join("")}`,
  );
  process.exitCode = 1;
} else {
  const log = createLogger(loaded.config.logLevel);
  // The same folder from `src/main.ts` and from `dist/main.cjs`.
  const pageDir = join(dirname(process.argv[1] ?? ""), "../dist/page");
  const connector = startConnector(loaded.config, { log, pageDir });
  const onSignal = (signal: NodeJS.Signals): void => {
    connector.shutdown(signal);
  };
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  void connector.done.then((code) => {
    process.exitCode = code;
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
  });
}
