import type { EnqueueBody, HubState } from "@llm-hub/protocol";
import { runInDurableObject } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { apiKeys, applications, keyUsageMonthly, requestLogs } from "../src/db/schema.js";
import { HubError } from "../src/errors.js";
import { ApplicationRepository } from "../src/repositories/apps.js";
import { UsageRepository } from "../src/repositories/usage.js";
import { estimateTokens } from "../src/services/context.js";
import { REFUSALS_LOGGED_PER_MINUTE } from "../src/services/inference.js";
import type { HubClient } from "../src/services/ports.js";
import { endedUsage, usageMonth, type RequestEnd } from "../src/services/usage.js";
import { newApiKey, type TestKey } from "./api-key-helpers.js";
import { db } from "./db-helpers.js";
import { unusedHub } from "./hub-fake.js";
import { eventually, frame } from "./node-helpers.js";
import { ask, endV1, errorOf, nextOf, play, QWEN, ready, resetV1, stub } from "./v1-helpers.js";

beforeEach(resetV1);

afterEach(async () => {
  vi.restoreAllMocks();
  await endV1();
});

const rowsOf = (key: TestKey) =>
  db().select().from(requestLogs).where(eq(requestLogs.apiKeyId, key.id)).orderBy(requestLogs.at);
const usageOf = (key: TestKey) =>
  db().select().from(keyUsageMonthly).where(eq(keyUsageMonthly.apiKeyId, key.id));

/** The hub writes after the answer was sent: waits for `n` rows, then checks that no more come. */
async function settledRows(key: TestKey, n: number) {
  await eventually(async () => {
    expect(await rowsOf(key)).toHaveLength(n);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const rows = await rowsOf(key);
  expect(rows).toHaveLength(n);
  return rows;
}

/** What `ask` costs before the first word: its question, estimated. */
const ASKED = estimateTokens("PROMPT-TEXT");

const month = () => usageMonth(Date.now());

describe("endedUsage", () => {
  const body: EnqueueBody = {
    requestId: "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d",
    priority: "api",
    apiKeyId: "0193b7f2-6c1e-7a3b-8c4d-000000000001",
    model: QWEN,
    messages: [{ role: "user", content: "x" }],
    options: { maxTokens: 1, numCtx: 4096 },
    keepAlive: "5m",
    output: { format: "openai-json", publicModel: "chat-default" },
    record: {
      at: Date.UTC(2026, 11, 31, 23, 59, 59, 999),
      source: "api",
      requestedModel: "chat-default",
    },
  };
  const done = (evalMs?: number): RequestEnd => ({
    body,
    terminal: {
      type: "done",
      finishReason: "stop",
      usage: { promptTokens: 12, completionTokens: 30 },
      timings: { queueMs: 1, totalMs: 900, ...(evalMs === undefined ? {} : { evalMs }) },
    },
    queueMs: 1,
    ttftMs: 5,
    totalMs: 900,
    writtenBytes: 90,
  });
  const cancelled = (writtenBytes: number | undefined, options = { maxTokens: 50, numCtx: 4096 }) =>
    endedUsage({ ...done(), terminal: undefined, writtenBytes, body: { ...body, options } });

  it("computes tokens per second, and leaves it empty without an eval time", () => {
    expect(endedUsage(done(250))?.entry.tokensPerSec).toBe(120);
    expect(endedUsage(done(0))?.entry.tokensPerSec).toBeNull();
    expect(endedUsage(done())?.entry).toMatchObject({ tokensPerSec: null, evalMs: null });
  });

  it("charges the UTC month in which the request started", () => {
    expect(endedUsage(done())?.charge).toEqual({
      apiKeyId: body.apiKeyId,
      month: "2026-12",
      tokens: 42,
    });
  });

  it("charges an estimate for a request that did not finish, and logs no tokens", () => {
    // The question: 1 token, and 4 for the message around it. The answer: 90 bytes, 23 tokens.
    expect(cancelled(90)?.charge?.tokens).toBe(5 + 23);
    expect(cancelled(0)?.charge?.tokens).toBe(5);
    expect(cancelled(90)?.entry).toMatchObject({ promptTokens: null, completionTokens: null });
    const failed = { type: "error", code: "TIMEOUT_IDLE", message: "x", retryable: false } as const;
    expect(endedUsage({ ...done(), terminal: failed })?.charge?.tokens).toBe(5 + 1);
  });

  it("charges not more than the request could have used, and nothing before the PC got it", () => {
    expect(cancelled(4000)?.charge?.tokens).toBe(5 + 50);
    expect(cancelled(4000, { maxTokens: 50, numCtx: 3 })?.charge?.tokens).toBe(3 + 50);
    expect(cancelled(undefined)?.charge?.tokens).toBe(0);
  });

  it("writes nothing without a record, and charges nobody without a key", () => {
    const unrecorded = { ...body };
    delete unrecorded.record;
    expect(endedUsage({ ...done(), body: unrecorded })).toBeUndefined();
    const keyless = { ...body };
    delete keyless.apiKeyId;
    const chat = endedUsage({ ...done(), body: keyless });
    expect(chat?.charge).toBeUndefined();
    expect(chat?.entry.apiKeyId).toBeNull();
  });
});

describe("requests the hub accepted", () => {
  it.each([true, false])("leave one row with everything known (stream %s)", async (stream) => {
    const connector = await ready();
    const key = await newApiKey();
    const before = Date.now();
    const answer = ask(key.key, { stream });
    await play(connector, { content: "ANSWER-TEXT" });
    const res = await answer;
    await res.text();
    const [row] = await settledRows(key, 1);
    expect(row).toMatchObject({
      id: res.headers.get("x-request-id"),
      source: "api",
      appId: key.appId,
      apiKeyId: key.id,
      requestedModel: "chat-default",
      model: QWEN,
      stream,
      status: "ok",
      errorCode: null,
      httpStatus: 200,
      promptTokens: 12,
      completionTokens: 3,
      loadMs: null,
    });
    expect(row?.at).toBeGreaterThanOrEqual(before);
    for (const ms of [row?.queueMs, row?.ttftMs, row?.totalMs])
      expect(ms).toEqual(expect.any(Number));
    expect(JSON.stringify(row)).not.toMatch(/PROMPT-TEXT|ANSWER-TEXT/);
    expect(await usageOf(key)).toEqual([
      { apiKeyId: key.id, month: month(), requests: 1, tokens: 15 },
    ]);
  });

  it("add up in the key's month and then reach its quota", async () => {
    const connector = await ready();
    const key = await newApiKey({ monthlyTokenQuota: 30 });
    for (let i = 1; i <= 2; i++) {
      const answer = ask(key.key);
      await play(connector, { content: "x" });
      expect((await answer).status).toBe(200);
      await settledRows(key, i);
    }
    expect(await usageOf(key)).toMatchObject([{ requests: 2, tokens: 30 }]);
    expect(await errorOf(await ask(key.key))).toMatchObject({ code: "quota_exceeded" });
    expect(await settledRows(key, 3)).toContainEqual(
      expect.objectContaining({ status: "error", errorCode: "quota_exceeded", httpStatus: 429 }),
    );
    // A refusal is not use of the key.
    expect(await usageOf(key)).toMatchObject([{ requests: 2, tokens: 30 }]);
  });

  it("keep their row when the application is deleted before they end", async () => {
    const connector = await ready();
    const key = await newApiKey();
    const answer = ask(key.key);
    const { id } = await nextOf(connector, "inference.request");
    await db().update(apiKeys).set({ revokedAt: 1 }).where(eq(apiKeys.id, key.id));
    expect(await new ApplicationRepository(db()).delete(key.appId, Date.now())).toBe(true);
    connector.send(frame("inference.delta", { content: "x" }, { id }));
    const usage = { promptTokens: 12, completionTokens: 3 };
    const payload = { finishReason: "stop", usage, timings: { totalMs: 5 } };
    connector.send(frame("inference.done", payload, { id }));
    expect((await answer).status).toBe(200);
    const [row] = await settledRows(key, 1);
    expect(row).toMatchObject({ appId: key.appId, status: "ok", completionTokens: 3 });
    expect(await usageOf(key)).toEqual([]);
    expect(await db().select().from(applications)).toEqual([]);
  });

  it("leave one row when the engine fails before the first token", async () => {
    const connector = await ready();
    const key = await newApiKey();
    const answer = ask(key.key);
    const { id } = await nextOf(connector, "inference.request");
    const payload = { code: "ENGINE_OOM", message: "oom", retryable: false };
    connector.send(frame("inference.error", payload, { id }));
    expect((await answer).status).toBe(502);
    const [row] = await settledRows(key, 1);
    expect(row).toMatchObject({
      status: "error",
      errorCode: "engine_error",
      httpStatus: 502,
      promptTokens: null,
      completionTokens: null,
      ttftMs: null,
    });
    // The question was sent to the PC.
    expect(await usageOf(key)).toMatchObject([{ requests: 1, tokens: ASKED }]);
  });

  it("keep the status of the failure when a stream breaks after its 200", async () => {
    const connector = await ready();
    const key = await newApiKey();
    const answer = ask(key.key, { stream: true });
    const { id } = await nextOf(connector, "inference.request");
    connector.send(frame("inference.delta", { content: "x" }, { id }));
    const res = await answer;
    expect(res.status).toBe(200);
    connector.ws.close(1000, "bye");
    await res.text();
    const [row] = await settledRows(key, 1);
    expect(row).toMatchObject({
      status: "error",
      errorCode: "node_disconnected",
      httpStatus: 502,
      ttftMs: expect.any(Number) as number,
    });
  });

  it("leave a cancelled row when the client leaves, queued or answering", async () => {
    const connector = await ready();
    const key = await newApiKey();
    const answer = ask(key.key, { stream: true });
    const { id } = await nextOf(connector, "inference.request");
    const abort = new AbortController();
    const queued = ask(key.key, {}, { signal: abort.signal });
    await eventually(async () => {
      const state = await (await stub().fetch("https://hub/state")).json<{ queue: unknown }>();
      expect(state.queue).toEqual({ inFlight: 1, waiting: 1 });
    });
    abort.abort();
    await Promise.allSettled([queued]);
    connector.send(frame("inference.delta", { content: "x" }, { id }));
    await (await answer).body?.cancel();
    const rows = await settledRows(key, 2);
    for (const row of rows) {
      expect(row).toMatchObject({
        status: "cancelled",
        errorCode: "cancelled",
        httpStatus: 499,
        promptTokens: null,
        completionTokens: null,
      });
    }
    // The one that was answering costs its question and one word, the queued one nothing.
    expect(await usageOf(key)).toMatchObject([{ requests: 2, tokens: ASKED + 1 }]);
  });

  it("reach the quota of a key that always leaves before the end", async () => {
    const connector = await ready();
    const key = await newApiKey({ monthlyTokenQuota: 100 });
    const answer = ask(key.key, { stream: true });
    const { id } = await nextOf(connector, "inference.request");
    connector.send(frame("inference.delta", { content: "x".repeat(400) }, { id }));
    await (await answer).body?.cancel();
    await settledRows(key, 1);
    expect(await errorOf(await ask(key.key))).toMatchObject({ code: "quota_exceeded" });
  });

  it("exceed the quota at most by what one running and four waiting requests can use", async () => {
    const connector = await ready();
    const key = await newApiKey({ monthlyTokenQuota: 1, rpmLimit: 100 });
    // All pass the check, because nothing has been counted yet.
    const answers = Array.from({ length: 5 }, () => ask(key.key));
    await eventually(async () => {
      const state = await (await stub().fetch("https://hub/state")).json<HubState>();
      expect(state.queue).toEqual({ inFlight: 1, waiting: 4 });
    });
    expect(await errorOf(await ask(key.key))).toMatchObject({ code: "key_queue_full" });
    for (let played = 0; played < 5; played++) {
      const { id, payload } = await nextOf(connector, "inference.request");
      const { numCtx, maxTokens } = payload.options as { numCtx: number; maxTokens: number };
      const usage = { promptTokens: numCtx, completionTokens: maxTokens }; // the most there can be
      const done = { finishReason: "length", usage, timings: { totalMs: 5 } };
      connector.send(frame("inference.done", done, { id }));
    }
    for (const { status } of await Promise.all(answers)) expect(status).toBe(200);
    await settledRows(key, 6);
    // ARCHITECTURE §3 "Quota": 5 × (4096 + 1024).
    expect(await usageOf(key)).toMatchObject([{ requests: 5, tokens: 25_600 }]);
    expect(await errorOf(await ask(key.key))).toMatchObject({ code: "quota_exceeded" });
  });

  it("are logged by the hub alone when they time out in the queue", async () => {
    const connector = await ready();
    const key = await newApiKey();
    const requestId = crypto.randomUUID();
    const running = ask(key.key);
    const { id } = await nextOf(connector, "inference.request");
    // `/v1` has no way to shorten the 60 s queue limit, so this one goes to the hub directly.
    const body: EnqueueBody = {
      requestId,
      priority: "api",
      apiKeyId: key.id,
      model: QWEN,
      messages: [{ role: "user", content: "x" }],
      options: { maxTokens: 1, numCtx: 4096 },
      keepAlive: "5m",
      output: { format: "openai-json", publicModel: QWEN },
      record: { at: Date.now(), source: "api", appId: key.appId, requestedModel: QWEN },
      timeouts: { queueMs: 30 },
    };
    const init = { method: "POST", body: JSON.stringify(body) };
    const res = await stub().fetch("https://hub/enqueue", init);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "QUEUE_TIMEOUT", logged: true });
    const [row] = await settledRows(key, 1);
    expect(row).toMatchObject({ id: requestId, errorCode: "queue_timeout", httpStatus: 503 });
    expect(row?.queueMs).toBeGreaterThanOrEqual(30);
    const payload = { code: "ENGINE_ERROR", message: "x", retryable: false };
    connector.send(frame("inference.error", payload, { id }));
    await running;
    await settledRows(key, 2);
  });

  it("still answer the client when the row cannot be written", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(UsageRepository.prototype, "ended").mockRejectedValue(new Error("D1_ERROR: limit"));
    const connector = await ready();
    const key = await newApiKey();
    const answer = ask(key.key);
    await play(connector, { content: "ok" });
    expect((await answer).status).toBe(200);
    await eventually(() => {
      expect(error.mock.calls.flat().join()).toContain("usage.write_failed");
      return Promise.resolve();
    });
    expect(await rowsOf(key)).toEqual([]);
  });
});

describe("requests the hub never accepted", () => {
  it("leave one row each, without charging the key", async () => {
    const key = await newApiKey({
      allowedModels: ["chat-default", "gemma3:1b"],
      rpmLimit: 1,
    });
    await ask(key.key, { model: "nope", stream: true });
    await ask(key.key, { model: QWEN });
    await ask(key.key); // offline
    const connector = await ready();
    const answer = ask(key.key);
    await play(connector, { content: "x" });
    await answer;
    await ask(key.key); // over the rate limit
    await runInDurableObject(stub(), (_i, ctx) => ctx.storage.put("paused", true));
    await ask(key.key, { model: "gemma3:1b" });
    const rows = await settledRows(key, 6);
    const codes = rows.map((r) => [r.errorCode, r.httpStatus, r.requestedModel, r.model, r.stream]);
    expect(codes).toHaveLength(6);
    expect(codes).toEqual(
      expect.arrayContaining([
        ["model_not_found", 404, "nope", null, true],
        ["model_not_allowed", 403, QWEN, QWEN, false],
        ["node_offline", 503, "chat-default", QWEN, false],
        [null, 200, "chat-default", QWEN, false],
        ["rate_limited", 429, "chat-default", QWEN, false],
        ["node_paused", 503, "gemma3:1b", "gemma3:1b", false],
      ]),
    );
    expect(await usageOf(key)).toMatchObject([{ requests: 1, tokens: 15 }]);
  });

  it("leave no row for an invalid body", async () => {
    const key = await newApiKey();
    await ask(key.key, { tools: [{}] });
    await ask(key.key, { temperature: 9 });
    expect(await settledRows(key, 0)).toEqual([]);
  });

  it("are limited to some rows per key and minute", async () => {
    let now = Date.now();
    const app = createApp({ clock: { now: () => now } });
    const [loop, other] = [await newApiKey(), await newApiKey()];
    const refused = (key: TestKey) => ask(key.key, { model: "nope" }, {}, app);
    for (let i = 0; i < REFUSALS_LOGGED_PER_MINUTE + 3; i++) {
      expect((await refused(loop)).status).toBe(404);
    }
    await refused(other);
    expect(await rowsOf(loop)).toHaveLength(REFUSALS_LOGGED_PER_MINUTE);
    expect(await rowsOf(other)).toHaveLength(1);
    now += 60_000;
    await refused(loop);
    expect(await rowsOf(loop)).toHaveLength(REFUSALS_LOGGED_PER_MINUTE + 1);
  });

  it("are left to the hub when it says it has logged them", async () => {
    const key = await newApiKey();
    const failing = (error: Error): HubClient => ({
      ...unusedHub,
      enqueue: () => Promise.reject(error),
      cancel: () => Promise.resolve(),
    });
    const init = { code: "timeout", httpStatus: 504, message: "Too slow" };
    const send = (error: Error) => ask(key.key, {}, {}, createApp({ hub: () => failing(error) }));
    await send(new HubError({ ...init, logged: true }));
    expect(await rowsOf(key)).toEqual([]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await send(new Error("the hub restarted"));
    expect(await rowsOf(key)).toMatchObject([{ errorCode: "internal", httpStatus: 500 }]);
  });

  it("never replace a row the hub has written", async () => {
    const connector = await ready();
    const key = await newApiKey();
    const answer = ask(key.key);
    await play(connector, { content: "x" });
    await answer;
    const [row] = await settledRows(key, 1);
    if (row === undefined) throw new Error("no row");
    await new UsageRepository(db()).refused({ ...row, status: "error", httpStatus: 500 });
    expect(await rowsOf(key)).toEqual([row]);
  });
});
