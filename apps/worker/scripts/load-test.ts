// `pnpm load:test <address> [model]` (ARCHITECTURE §3 "Load test"): 62 questions through `/v1`. The key
// comes from LOAD_TEST_KEY, or it is asked for and not shown. Never from the command line, which ends
// up in shell history.

import { Input } from "./input.js";
import { siteUrl } from "./live.js";
import { runLoad } from "./load.js";

const [address, model = "chat-default", ...rest] = process.argv.slice(2);

let site: URL;
try {
  if (address === undefined || rest.length > 0) throw new Error("Give an address");
  site = siteUrl(address);
} catch (error) {
  console.error(`load:test: ${error instanceof Error ? error.message : String(error)}`);
  console.error("usage: pnpm load:test https://llm-hub.<account>.workers.dev [model]");
  process.exit(1);
}

const apiKey = (process.env.LOAD_TEST_KEY ?? (await new Input().secret("API key: "))).trim();
if (!/^llmh_\S+$/.test(apiKey)) {
  console.error("load:test: that is not an API key of llm-hub");
  process.exit(1);
}

console.log("Asking 62 questions. This takes a minute or two and keeps the GPU busy.");
const { lines, problems } = await runLoad({ site, apiKey, model });
console.log(lines.join("\n"));
if (problems.length === 0) {
  console.log("The queue works as designed.");
} else {
  console.error(["Not as designed:", ...problems].join("\n- "));
  if (problems.some((problem) => problem.includes("rate_limited"))) {
    console.error("Give the key a limit of 100 requests per minute, wait a minute and try again.");
  }
  if (problems.some((problem) => problem.includes("model_not_found"))) {
    console.error(`There is no exposed model or alias "${model}". Give a name after the address.`);
  }
  process.exitCode = 1;
}
