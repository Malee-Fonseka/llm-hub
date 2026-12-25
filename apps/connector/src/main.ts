// Connector entry point: `pnpm dev:connector` (tsx) or `node dist/main.cjs` (Docker, task 1.8).
import { loadConfig } from "./config.js";
import { startConnector } from "./connector.js";
import { createLogger } from "./log.js";

const loaded = loadConfig(process.env);
if (!loaded.ok) {
  process.stderr.write(
    `Invalid connector configuration (see docs/LOCAL_NODE.md §2):\n${loaded.problems
      .map((problem) => `  - ${problem}\n`)
      .join("")}`,
  );
  process.exitCode = 1;
} else {
  const log = createLogger(loaded.config.logLevel);
  const connector = startConnector(loaded.config, { log });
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
