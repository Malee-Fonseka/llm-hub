import type { EnqueueBody, HubState } from "@llm-hub/protocol";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { keyUsageMonthly } from "../src/db/schema.js";
import { V1_BODY_MAX_BYTES } from "../src/routes/v1.js";
import type { HubClient } from "../src/services/ports.js";
import { callV1, newApiKey } from "./api-key-helpers.js";
import { db } from "./db-helpers.js";
import { unusedHub } from "./hub-fake.js";
import { eventually, frame } from "./node-helpers.js";
import {
  app,
  ask,
  endV1,
  errorOf,
  MESSAGES,
  nextOf,
  play,
  post,
  QWEN,
  ready,
  resetV1,
  stub,
} from "./v1-helpers.js";

// `/v1` from the HTTP request to a connector played by the test, and back.

beforeEach(resetV1);

afterEach(async () => {
  vi.restoreAllMocks();
  await endV1();
});

describe("GET /v1/models", () => {
  const list = async (allowedModels: string[] | null) => {
    const { key } = await newApiKey({ allowedModels });
    const res = await callV1(app, "/v1/models", key);
    expect(res.status).toBe(200);
    return res.json<{ object: string; data: { id: string }[] }>();
  };

  it("lists served models, then aliases that point to one", async () => {
    expect(await list(null)).toEqual({
      object: "list",
      data: [
        { id: "gemma3:1b", object: "model", created: 1_765_584_000, owned_by: "local" },
        { id: QWEN, object: "model", created: 1_765_584_000, owned_by: "local" },
        { id: "chat-default", object: "model", created: 1_765_584_001, owned_by: "alias" },
      ],
    });
  });

  it.each([
    [["chat-default"], ["chat-default"]],
    [[QWEN], [QWEN, "chat-default"]],
    [["hidden:1b", "to-hidden"], []],
  ])("with the allowlist %j shows %j", async (allowed, ids) => {
    expect((await list(allowed)).data.map((m) => m.id)).toEqual(ids);
  });
});

describe("POST /v1/chat/completions", () => {
  it("answers with one chat.completion", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const answer = ask(key, { temperature: 0.3, max_tokens: 50 });
    const request = await play(
      connector,
      { reasoning: "hm" },
      { content: "Hel" },
      { content: "lo" },
    );
    expect(request.payload).toEqual({
      model: QWEN,
      messages: MESSAGES,
      options: { temperature: 0.3, maxTokens: 50, numCtx: 4096, think: false },
      keepAlive: "5m",
    });
    const res = await answer;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      id: `chatcmpl-${res.headers.get("x-request-id") ?? ""}`,
      object: "chat.completion",
      model: "chat-default",
      choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    });
  });

  it("streams chunks, with usage when asked for", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const answer = ask(key, { stream: true, stream_options: { include_usage: true } });
    await play(connector, { reasoning: "SECRET" }, { content: "Hi" });
    const res = await answer;
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    const blocks = text.trimEnd().split("\n\n");
    expect(blocks).toHaveLength(5);
    expect(blocks[1]).toContain('"delta":{"content":"Hi"}');
    expect(blocks[3]).toContain('"total_tokens":15');
    expect(blocks[4]).toBe("data: [DONE]");
  });

  it("caps max_tokens and puts the model's defaults under the request's values", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const options = async (extra: Record<string, unknown>) => {
      const answer = ask(key, { model: "gemma3:1b", ...extra });
      const { payload } = await play(connector, { content: "x" });
      await (await answer).text();
      return payload.options;
    };
    const defaults = { numCtx: 4096, maxTokens: 1024, think: true };
    expect(await options({})).toEqual({ ...defaults, seed: 5 });
    expect(await options({ max_tokens: 99_999, seed: 6 })).toEqual({ ...defaults, seed: 6 });
  });

  it.each(["nope", "hidden:1b", "to-hidden", "gone:1b"])("answers 404 for %s", async (model) => {
    const { key } = await newApiKey();
    expect(await errorOf(await ask(key, { model }))).toEqual({
      status: 404,
      type: "invalid_request_error",
      code: "model_not_found",
      param: "model",
    });
  });

  it.each([
    ["chat-default", ["chat-default"], true],
    ["chat-default", [QWEN], true],
    [QWEN, [QWEN], true],
    [QWEN, ["chat-default"], false],
    ["gemma3:1b", [QWEN], false],
    [QWEN, [], false],
  ])("asking for %s with the allowlist %j: allowed %s", async (model, allowedModels, allowed) => {
    const { key } = await newApiKey({ allowedModels });
    // No node is connected, so an allowed request gets as far as 503.
    expect(await errorOf(await ask(key, { model }))).toMatchObject(
      allowed
        ? { status: 503, code: "node_offline" }
        : { status: 403, type: "permission_error", code: "model_not_allowed", param: "model" },
    );
  });

  it("stops a key at its monthly quota, counting only the current month", async () => {
    const { key, id } = await newApiKey({ monthlyTokenQuota: 100 });
    const month = new Date().toISOString().slice(0, 7);
    const usage = { apiKeyId: id, requests: 1 };
    await db()
      .insert(keyUsageMonthly)
      .values([
        { ...usage, month: "2020-01", tokens: 5_000 },
        { ...usage, month, tokens: 99 },
      ]);
    expect(await errorOf(await ask(key))).toMatchObject({ code: "node_offline" });
    await db().update(keyUsageMonthly).set({ tokens: 100 });
    expect(await errorOf(await ask(key))).toEqual({
      status: 429,
      type: "rate_limit_error",
      code: "quota_exceeded",
      param: null,
    });
  });

  it("refuses bad bodies with 400 and large ones with 413", async () => {
    const { key } = await newApiKey();
    expect(await errorOf(await post(key, "{oops"))).toMatchObject({
      status: 400,
      code: "invalid_request",
      param: null,
    });
    expect(await errorOf(await ask(key, { tools: [{}] }))).toMatchObject({
      status: 400,
      code: "unsupported_parameter",
      param: "tools",
    });
    const large = { status: 413, code: "request_too_large" };
    const text = "é".repeat(V1_BODY_MAX_BYTES / 2 + 1);
    expect(await errorOf(await post(key, text))).toMatchObject(large);
    // Without a Content-Length, the limit is found while reading.
    const chunk = new TextEncoder().encode("x".repeat(400_000));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const res = await post(key, "", { body });
    expect(await errorOf(res)).toMatchObject(large);
    expect(sent).toBeLessThan(10);
  });

  it("accepts a body right at the limit and gets it to the node", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const request = (content: string) =>
      JSON.stringify({ model: QWEN, messages: [{ role: "user", content }] });
    const content = "x".repeat(V1_BODY_MAX_BYTES - request("").length);
    const answer = post(key, request(content));
    const { payload } = await play(connector, { content: "ok" });
    expect(payload.messages).toEqual([{ role: "user", content }]);
    expect((await answer).status).toBe(200);
  });

  it("answers 503 storage_unavailable when the model lookup fails", async () => {
    const { key } = await newApiKey();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.includes('from "models"')) throw new Error("D1_ERROR: over the daily limit");
      return prepare(sql);
    });
    const expected = { status: 503, code: "storage_unavailable" };
    expect(await errorOf(await ask(key))).toMatchObject(expected);
    expect(await errorOf(await callV1(app, "/v1/models", key))).toMatchObject(expected);
  });

  it("passes on the hub's refusals: paused, rate limit, full queue and the key's share", async () => {
    const connector = await ready();
    const { key } = await newApiKey({ rpmLimit: 1 });
    const answer = ask(key);
    await play(connector, { content: "x" });
    expect((await answer).status).toBe(200);
    const limited = await ask(key);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(50);
    expect(await errorOf(limited)).toMatchObject({ status: 429, code: "rate_limited" });

    const { key: busy } = await newApiKey({ rpmLimit: 100 });
    const abort = new AbortController();
    const { key: second } = await newApiKey({ rpmLimit: 100 });
    const { key: third } = await newApiKey({ rpmLimit: 100 });
    const waiting: Promise<Response>[] = [];
    for (const [key, count] of [
      [busy, 5],
      [second, 4],
    ] as const) {
      for (let i = 0; i < count; i++) waiting.push(ask(key, {}, { signal: abort.signal }));
      await eventually(async () => {
        const state = await (await stub().fetch("https://hub/state")).json<HubState>();
        expect(state.queue.waiting).toBe(waiting.length - 1);
      });
    }
    const share = await ask(busy);
    expect(share.headers.get("retry-after")).toBe("10");
    expect(await errorOf(share)).toMatchObject({
      status: 429,
      type: "rate_limit_error",
      code: "key_queue_full",
    });
    const full = await ask(third);
    expect(full.headers.get("retry-after")).toBe("10");
    expect(await errorOf(full)).toMatchObject({ status: 503, code: "queue_full" });
    abort.abort();
    await Promise.allSettled(waiting);

    await runInDurableObject(stub(), (_i, ctx) => ctx.storage.put("paused", true));
    expect(await errorOf(await ask(busy))).toMatchObject({ status: 503, code: "node_paused" });
  });

  it.each([true, false])(
    "gives an engine failure its status and a fixed message (stream %s)",
    async (stream) => {
      const connector = await ready();
      const { key } = await newApiKey();
      const answer = ask(key, { stream });
      const { id } = await nextOf(connector, "inference.request");
      const payload = { code: "ENGINE_OOM", message: "cuda /root/.ollama", retryable: false };
      connector.send(frame("inference.error", payload, { id }));
      const res = await answer;
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({
        error: {
          message: "The model ran out of GPU memory",
          type: "server_error",
          param: null,
          code: "engine_error",
        },
      });
    },
  );

  it("maps a PROTOCOL_ERROR of the node to 502, not to our own 500", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const answer = ask(key);
    const { id } = await nextOf(connector, "inference.request");
    const payload = { code: "PROTOCOL_ERROR", message: "bad frame", retryable: false };
    connector.send(frame("inference.error", payload, { id }));
    expect(await errorOf(await answer)).toMatchObject({ status: 502, code: "engine_error" });
  });

  it.each([true, false])(
    "stops the node when the client leaves before the first token (stream %s)",
    async (stream) => {
      const connector = await ready();
      const { key } = await newApiKey();
      const abort = new AbortController();
      const answer = ask(key, { stream }, { signal: abort.signal });
      const { id } = await nextOf(connector, "inference.request");
      abort.abort();
      expect(await nextOf(connector, "inference.cancel")).toMatchObject({
        id,
        payload: { reason: "client_disconnected" },
      });
      await Promise.allSettled([answer]);
    },
  );

  it("stops the node when the client leaves mid-stream", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const answer = ask(key, { stream: true });
    const { id } = await nextOf(connector, "inference.request");
    connector.send(frame("inference.delta", { content: "x" }, { id }));
    const res = await answer;
    await res.body?.cancel();
    expect(await nextOf(connector, "inference.cancel")).toMatchObject({ id });
  });

  it("tells the hub itself when the client leaves before the response starts", async () => {
    const abort = new AbortController();
    const seen: EnqueueBody[] = [];
    const cancel = vi.fn<HubClient["cancel"]>(() => Promise.resolve());
    const hub: HubClient = {
      ...unusedHub,
      enqueue: (body) => {
        seen.push(body);
        // The client leaves now; a hub that does not see the signal would go on.
        abort.abort();
        return Promise.reject(new Error("ended"));
      },
      cancel,
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { key, id, appId } = await newApiKey({ rpmLimit: 7 });
    await ask(key, {}, { signal: abort.signal }, createApp({ hub: () => hub }));
    const [body] = seen;
    expect(body).toMatchObject({
      priority: "api",
      apiKeyId: id,
      rpmLimit: 7,
      output: { format: "openai-json", publicModel: "chat-default" },
      record: { source: "api", appId, requestedModel: "chat-default" },
    });
    expect(cancel.mock.calls).toEqual([[body?.requestId]]);
  });

  it("never logs the prompt or the answer", async () => {
    const lines: string[] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((line: string) => {
        lines.push(line);
      });
    }
    const connector = await ready();
    const { key } = await newApiKey();
    const answer = ask(key);
    await play(connector, { content: "ANSWER-TEXT" });
    expect(await (await answer).text()).toContain("ANSWER-TEXT");
    await ask(key, { model: "nope" });
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.join("\n")).not.toMatch(/PROMPT-TEXT|ANSWER-TEXT/);
  });
});
