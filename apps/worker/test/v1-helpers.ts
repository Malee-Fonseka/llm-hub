import type { HubState } from "@llm-hub/protocol";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { hubStub } from "../src/adapters/hub.js";
import { createApp } from "../src/app.js";
import { modelAliases, models } from "../src/db/schema.js";
import { callV1 } from "./api-key-helpers.js";
import { db, resetAuthTables, resetServingTables } from "./db-helpers.js";
import { closeAll, connect, eventually, frame, type TestConnector, HELLO } from "./node-helpers.js";

// For tests of `/v1` from the HTTP request to a connector played by the test, and back.

export const QWEN = "qwen3:1.7b";
const PATH = "/v1/chat/completions";
export const MESSAGES = [{ role: "user", content: "PROMPT-TEXT" }];
export const app = createApp();

/** What `post` got since the last `endV1`. */
const answers: Response[] = [];

export async function post(key: string, body: unknown, init: RequestInit = {}, to = app) {
  const answer = await callV1(to, PATH, key, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
  });
  answers.push(answer);
  return answer;
}
export const ask = (
  key: string,
  extra: Record<string, unknown> = {},
  init: RequestInit = {},
  to = app,
) => post(key, { model: "chat-default", messages: MESSAGES, ...extra }, init, to);

/** `type`, `code` and `param` of an OpenAI error body, with the status. */
export async function errorOf(res: Response) {
  const { error } = await res.json<{ error: Record<string, unknown> }>();
  return { status: res.status, type: error.type, code: error.code, param: error.param };
}

export const stub = () => hubStub(env);

/** `maxConcurrency`: how many requests the PC offers to run at once. */
export async function ready(maxConcurrency = 1): Promise<TestConnector> {
  const connector = await connect();
  await connector.hello({ ...HELLO, maxConcurrency });
  return connector;
}

export async function nextOf(connector: TestConnector, type: string) {
  for (;;) {
    const f = await connector.next();
    if (f.type === type) return f as typeof f & { id: string };
  }
}

/** Plays the model: waits for the request and answers it with these chunks. */
export async function play(connector: TestConnector, ...deltas: Record<string, string>[]) {
  const request = await nextOf(connector, "inference.request");
  const { id } = request;
  for (const delta of deltas) connector.send(frame("inference.delta", delta, { id }));
  const usage = { promptTokens: 12, completionTokens: 3 };
  const payload = { finishReason: "stop", usage, timings: { totalMs: 5 } };
  connector.send(frame("inference.done", payload, { id }));
  return request;
}

/** Empties D1 and the hub, then adds two served models, a hidden one, a removed one and aliases. */
export async function resetV1(): Promise<void> {
  await resetAuthTables();
  await resetServingTables();
  const base = { installed: true, updatedAt: 1_765_584_000_123 };
  await db()
    .insert(models)
    .values([
      { ...base, name: QWEN, exposed: true },
      { ...base, name: "gemma3:1b", exposed: true, defaultParams: { think: true, seed: 5 } },
      { ...base, name: "hidden:1b", exposed: false },
      { ...base, name: "gone:1b", exposed: true, installed: false },
    ]);
  await db()
    .insert(modelAliases)
    .values([
      { alias: "chat-default", modelName: QWEN, updatedAt: 1_765_584_001_000 },
      { alias: "to-hidden", modelName: "hidden:1b", updatedAt: 1 },
    ]);
  await runInDurableObject(stub(), async (_instance, ctx) => {
    for (const ws of ctx.getWebSockets()) ws.close(1000, "test-reset");
    await ctx.storage.deleteAll();
    await ctx.storage.deleteAlarm();
  });
}

/**
 * Closes the connectors and waits until the hub has nothing left to do (call in afterEach). Answers that
 * a test did not read are cancelled: the hub counts as busy until then, and could not be evicted.
 */
export async function endV1(): Promise<void> {
  closeAll();
  await eventually(async () => {
    const state = await (await stub().fetch("https://hub/state")).json<HubState>();
    expect(state.queue).toEqual({ inFlight: 0, waiting: 0 });
  });
  for (const { body, bodyUsed } of answers.splice(0)) {
    if (body !== null && !bodyUsed && !body.locked) await body.cancel();
  }
}
