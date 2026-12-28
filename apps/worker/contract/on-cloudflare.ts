import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { startWith } from "./harness.js";

// Setup file: llm-hub is the real Worker on a local port, with its own secrets and an empty database in a temporary
// place. Neither `.dev.vars` nor the local development database is used.

const base64Key = () => randomBytes(32).toString("base64");

startWith(async () => {
  const { createTestHarness } = await import("wrangler"); // slow, and not every test file needs it
  const secrets = {
    NODE_TOKEN: base64Key(),
    TOTP_ENC_KEY: base64Key(),
    API_KEY_PEPPER: base64Key(),
  };
  const configPath = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href);
  const server = createTestHarness({ workers: [{ configPath, secrets }] });
  const { url } = await server.listen();
  const worker = server.getWorker<Env>();
  await worker.applyD1Migrations("DB");
  return {
    url,
    origin: url.origin,
    env: await worker.getEnv(),
    from: (ip) => ({ "CF-Connecting-IP": ip }),
    close: () => server.close(),
  };
});
