// `pnpm load:test <address> [model] [--parallel <n>]` (docs/guides/operate.md "Check a site"): questions through
// `/v1`, with `n` as in the PC's PARALLEL_REQUESTS. The key comes from LOAD_TEST_KEY, or it is asked for
// and not shown. Never from the command line, which ends up in shell history.

import { parseArgs } from "node:util";
import { CONCURRENCY_MAX } from "@llm-hub/protocol";
import { Input } from "./input.js";
import { siteUrl } from "./live.js";
import { questions, runLoad } from "./load.js";

let site: URL;
let model: string;
let parallel: number;
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { parallel: { type: "string", default: "1" } },
  });
  const [address, name = "chat-default", ...rest] = positionals;
  model = name;
  parallel = /^\d$/.test(values.parallel) ? Number(values.parallel) : 0;
  if (parallel < 1 || parallel > CONCURRENCY_MAX) {
    throw new Error(`--parallel must be from 1 to ${String(CONCURRENCY_MAX)}`);
  }
  if (address === undefined || rest.length > 0) throw new Error("Give an address");
  site = siteUrl(address);
} catch (error) {
  console.error(`load:test: ${error instanceof Error ? error.message : String(error)}`);
  console.error(
    "usage: pnpm load:test https://llm-hub.<account>.workers.dev [model] [--parallel <n>]",
  );
  process.exit(1);
}

const apiKey = (process.env.LOAD_TEST_KEY ?? (await new Input().secret("API key: "))).trim();
if (!/^llmh_\S+$/.test(apiKey)) {
  console.error("load:test: that is not an API key of llm-hub");
  process.exit(1);
}

console.log(
  `Asking ${String(questions(parallel))} questions. This takes a minute or two and keeps the GPU busy.`,
);
const { lines, problems } = await runLoad({ site, apiKey, model, parallel });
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
