// Checks the model download with the real Ollama: cancels it, continues it, finishes it, and deletes
// the model again. The unit tests use a fake Ollama. How and when to run it: docs/guides/connect-pc.md §7.
//   pnpm --filter @llm-hub/connector check:download

import { randomUUID } from "node:crypto";
import type { ConnectorFrameInput } from "@llm-hub/protocol";
import { OllamaAdapter } from "../src/engine/ollama/chat.js";
import { createLogger } from "../src/log.js";
import { OpQueue, type OpFrame } from "../src/ops/queue.js";
import type { OpResult } from "../src/ops/result.js";

const MODEL = "smollm2:135m"; // about 270 MB, one of the smallest chat models
const CANCEL_AFTER = 5_000_000; // bytes received in this run
const MB = 1_000_000;
const url = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";

const engine = new OllamaAdapter(url, createLogger("error"));
type Progress = Extract<ConnectorFrameInput, { type: "op.progress" }>["payload"];
let onProgress: (progress: Progress) => void = () => undefined;
let onResult: (result: OpResult) => void = () => undefined;
const queue = new OpQueue({
  engine,
  send: (frame) => {
    if (frame.type === "op.progress") onProgress(frame.payload);
    if (frame.type === "op.result") onResult(frame.payload);
    return true;
  },
  report: () => Promise.resolve(),
  log: createLogger("error"),
});

const isInstalled = async () => (await engine.listModels()).some(({ name }) => name === MODEL);

function check(ok: boolean, text: string): void {
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${text}\n`);
  if (!ok) process.exitCode = 1;
}

function run(type: "model.pull" | "model.delete"): { id: string; result: Promise<OpResult> } {
  const frame: OpFrame = { type, id: randomUUID(), ts: Date.now(), payload: { name: MODEL } };
  const result = new Promise<OpResult>((resolve) => {
    onResult = resolve;
  });
  queue.add(frame);
  return { id: frame.id, result };
}

/** Downloads, and cancels after `cancelAfter` new bytes if given. */
async function pull(cancelAfter = Infinity) {
  let first: number | undefined;
  let completed = 0;
  let frames = 0;
  let id = "";
  const startedAt = Date.now();
  onProgress = (progress) => {
    frames += 1;
    if (progress.completed === undefined || progress.total === undefined) return;
    ({ completed } = progress);
    first ??= completed;
    const done = `${(completed / MB).toFixed(1)} of ${(progress.total / MB).toFixed(1)} MB`;
    process.stdout.write(`\r      ${done}   `);
    if (completed - first >= cancelAfter) queue.cancel(id);
  };
  const op = run("model.pull");
  ({ id } = op);
  const result = await op.result;
  process.stdout.write("\n");
  return { result, first: first ?? 0, completed, frames, seconds: (Date.now() - startedAt) / 1000 };
}

async function main(): Promise<void> {
  if (await isInstalled()) {
    throw new Error(`${MODEL} is already installed. Delete it first if you do not need it.`);
  }
  process.stdout.write(`Downloading ${MODEL} from the Ollama library with ${url}\n`);

  const stopped = await pull(CANCEL_AFTER);
  check(!stopped.result.ok && stopped.result.code === "CANCELLED", "a running download stops");
  check(!(await isInstalled()), "the stopped model is not listed");

  const rest = await pull();
  // Ollama keeps what it had written, which can be a little less than what it reported.
  const kept = `${(rest.first / MB).toFixed(1)} MB of ${(stopped.completed / MB).toFixed(1)} MB kept`;
  check(rest.first >= stopped.completed / 2, `the next download continues (${kept})`);
  check(rest.result.ok, `it finishes${rest.result.ok ? "" : `: ${rest.result.message}`}`);
  if (!rest.result.ok) return; // run this again: it continues from here
  check(await isInstalled(), "the model is listed");
  check(
    rest.frames <= rest.seconds * 2 + 1,
    `progress is limited to 2 a second (${String(rest.frames)} in ${rest.seconds.toFixed(0)} s)`,
  );

  check((await run("model.delete").result).ok, "the model is deleted again");
  check(!(await isInstalled()), "and not listed any more");
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
