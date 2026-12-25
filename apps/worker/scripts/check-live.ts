// `pnpm check:live <address>` (SECURITY §14): looks at the deployed site from outside. With `--built`,
// after a deployment, it waits until the site shows the page in `apps/web/dist`. In CI the address
// comes from APP_URL.

import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { checkLive, siteUrl, type LiveCheck } from "./live.js";

// Cloudflare needs a moment to show a new version everywhere.
const TRIES = 12;
const PAUSE_MS = 5_000;

const args = process.argv.slice(2);
const built = args.includes("--built");
const [address = process.env.APP_URL, ...rest] = args.filter((arg) => arg !== "--built");

let options: LiveCheck;
try {
  if (address === undefined || rest.length > 0) throw new Error("Give one address");
  const site = siteUrl(address);
  options = built
    ? {
        site,
        builtPage: readFileSync(new URL("../../web/dist/index.html", import.meta.url), "utf8"),
      }
    : { site };
} catch (error) {
  console.error(`check:live: ${error instanceof Error ? error.message : String(error)}`);
  console.error("usage: pnpm check:live https://llm-hub.<account>.workers.dev [--built]");
  process.exit(1);
}

let problems = await checkLive(options);
for (let i = 1; built && problems.length > 0 && i < TRIES; i++) {
  await sleep(PAUSE_MS);
  problems = await checkLive(options);
}
if (problems.length === 0) {
  console.log(`The site works${built ? " and shows the new version" : ""}.`);
} else {
  console.error(["The site has problems:", ...problems].join("\n- "));
  process.exitCode = 1;
}
