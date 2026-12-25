import { hubRejection, hubState, type EnqueueBody, type HubEvent } from "@llm-hub/protocol";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hubStub } from "../src/adapters/hub.js";
import { DurableHubClient } from "../src/adapters/hub-client.js";
import { createApp } from "../src/app.js";
import { AppError } from "../src/errors.js";
import { closeAll, connect, eventually, frame, type TestConnector } from "./node-helpers.js";

const stub = () => hubStub(env);

function body(extra: Partial<EnqueueBody> = {}): EnqueueBody {
  return {
    requestId: crypto.randomUUID(),
    priority: "api",
    model: "qwen3:1.7b",
    messages: [{ role: "user", content: "PROMPT-TEXT" }],
    options: { maxTokens: 16, numCtx: 4096 },
    keepAlive: "5m",
    output: { format: "events" },
    ...extra,
  };
}

function enqueue(b: unknown, init: RequestInit = {}): Promise<Response> {
  return stub().fetch("https://hub/enqueue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b),
    ...init,
  });
}

/** Reads SSE events from a hub response body. */
function events(response: Response) {
  if (response.body === null) throw new Error("no body");
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const read = async (): Promise<HubEvent | undefined> => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (data !== undefined) return JSON.parse(data.slice(6)) as HubEvent;
        continue;
      }
      const { done, value } = await reader.read();
      if (done) return undefined;
      buffer += decoder.decode(value, { stream: true });
    }
  };
  return {
    reader,
    next: read,
    async rest(): Promise<HubEvent[]> {
      const out: HubEvent[] = [];
      for (let e = await read(); e !== undefined; e = await read()) out.push(e);
      return out;
    },
  };
}

async function readyConnector(): Promise<TestConnector> {
  const connector = await connect();
  await connector.hello();
  return connector;
}

/** The next hub frame of one of these types, skipping others (e.g. node.refresh). */
async function nextOf(connector: TestConnector, ...types: string[]) {
  for (;;) {
    const f = await connector.next();
    if (types.includes(f.type)) return f as typeof f & { id?: string };
  }
}

async function state() {
  return hubState.parse(await (await stub().fetch("https://hub/state")).json());
}

beforeEach(async () => {
  await runInDurableObject(stub(), async (_instance, ctx) => {
    for (const ws of ctx.getWebSockets()) ws.close(1000, "test-reset");
    await ctx.storage.deleteAll();
    await ctx.storage.deleteAlarm();
  });
});

afterEach(async () => {
  closeAll();
  // Requests left by a test fail with NODE_DISCONNECTED once its sockets are gone.
  await eventually(async () => {
    expect((await state()).queue).toEqual({ inFlight: 0, waiting: 0 });
  });
});

describe("POST /enqueue", () => {
  it("streams start, deltas and done as SSE events", async () => {
    const connector = await readyConnector();
    const b = body();
    const res = await enqueue(b);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const request = await nextOf(connector, "inference.request");
    expect(request).toMatchObject({
      id: b.requestId,
      payload: { model: "qwen3:1.7b", messages: b.messages, options: b.options, keepAlive: "5m" },
    });
    connector.send(frame("inference.delta", { content: "Hel" }, { id: b.requestId }));
    connector.send(
      frame("inference.delta", { reasoning: "hm", content: "lo" }, { id: b.requestId }),
    );
    connector.send(
      frame(
        "inference.done",
        {
          finishReason: "stop",
          usage: { promptTokens: 4, completionTokens: 2 },
          timings: { totalMs: 50, loadMs: 1, evalMs: 20 },
        },
        { id: b.requestId },
      ),
    );
    const all = await events(res).rest();
    expect(all.map((e) => e.type)).toEqual(["start", "delta", "delta", "done"]);
    expect(all[0]).toMatchObject({ type: "start", requestId: b.requestId });
    expect(all[2]).toEqual({ type: "delta", reasoning: "hm", content: "lo" });
    expect(all[3]).toMatchObject({
      finishReason: "stop",
      usage: { promptTokens: 4, completionTokens: 2 },
      timings: { loadMs: 1, evalMs: 20 },
    });
  });

  it("writes the exact SSE bytes", async () => {
    const connector = await readyConnector();
    const b = body();
    const res = await enqueue(b);
    await nextOf(connector, "inference.request");
    connector.send(
      frame(
        "inference.error",
        { code: "ENGINE_OOM", message: "oom", retryable: false },
        { id: b.requestId },
      ),
    );
    const text = await res.text();
    expect(text).toMatch(
      /^event: start\ndata: \{"type":"start","requestId":"[0-9a-f-]+","queueMs":\d+\}\n\n/,
    );
    expect(
      text.endsWith(
        'event: error\ndata: {"type":"error","code":"ENGINE_OOM","message":"oom","retryable":false}\n\n',
      ),
    ).toBe(true);
  });

  it.each([
    ["offline", 503, "NODE_OFFLINE"],
    ["paused", 503, "NODE_PAUSED"],
  ] as const)("rejects when the node is %s", async (which, status, code) => {
    if (which === "paused") {
      await readyConnector();
      await runInDurableObject(stub(), (_i, ctx) => ctx.storage.put("paused", true));
    }
    const res = await enqueue(body());
    expect(res.status).toBe(status);
    expect(hubRejection.parse(await res.json())).toMatchObject({ code, logged: false });
  });

  it("rejects over the key's rate limit with retryAfterSec", async () => {
    const connector = await readyConnector();
    const apiKeyId = crypto.randomUUID();
    const first = body({ apiKeyId, rpmLimit: 1 });
    expect((await enqueue(first)).status).toBe(200);
    await nextOf(connector, "inference.request");
    const res = await enqueue(body({ apiKeyId, rpmLimit: 1 }));
    expect(res.status).toBe(429);
    const rejection = hubRejection.parse(await res.json());
    expect(rejection.code).toBe("RATE_LIMITED");
    expect(rejection.retryAfterSec).toBeGreaterThan(50);
  });

  it("rejects a ninth waiting request with QUEUE_FULL and reports the queue in /state", async () => {
    await readyConnector();
    for (let i = 0; i < 9; i++) expect((await enqueue(body())).status).toBe(200);
    expect((await state()).queue).toEqual({ inFlight: 1, waiting: 8 });
    const res = await enqueue(body());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      code: "QUEUE_FULL",
      message: "The queue is full",
      retryAfterSec: 10,
      logged: false,
    });
  });

  it.each([
    ["a body that is not JSON", "{oops", 400],
    ["an invalid body", { requestId: "nope" }, 400],
  ])("refuses %s with PROTOCOL_ERROR", async (_label, value, status) => {
    await readyConnector();
    const res =
      typeof value === "string"
        ? await stub().fetch("https://hub/enqueue", { method: "POST", body: value })
        : await enqueue("requestId" in value ? value : body(value));
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code: "PROTOCOL_ERROR", logged: false });
  });

  it("fails a request that waits too long with QUEUE_TIMEOUT", async () => {
    const connector = await readyConnector();
    await enqueue(body());
    await nextOf(connector, "inference.request");
    const waiting = await enqueue(body({ timeouts: { queueMs: 50 } }));
    expect(await events(waiting).rest()).toMatchObject([{ type: "error", code: "QUEUE_TIMEOUT" }]);
  });

  it("on an idle timeout cancels on the connector and fails the stream", async () => {
    const connector = await readyConnector();
    const b = body({ timeouts: { idleMs: 50 } });
    const stream = events(await enqueue(b));
    await nextOf(connector, "inference.request");
    connector.send(frame("inference.delta", { content: "ANSWER-TEXT" }, { id: b.requestId }));
    expect(await nextOf(connector, "inference.cancel")).toMatchObject({
      id: b.requestId,
      payload: { reason: "timeout" },
    });
    expect((await stream.rest()).map((e) => e.type === "error" && e.code)).toEqual([
      false,
      false,
      "TIMEOUT_IDLE",
    ]);
  });

  it.each([
    ["before the first delta", 0],
    ["after the first delta", 1],
  ])("sends inference.cancel when the client cancels %s", async (_label, deltas) => {
    const connector = await readyConnector();
    const b = body();
    const stream = events(await enqueue(b));
    await nextOf(connector, "inference.request");
    expect(await stream.next()).toMatchObject({ type: "start" });
    for (let i = 0; i < deltas; i++) {
      connector.send(frame("inference.delta", { content: "ANSWER-TEXT" }, { id: b.requestId }));
      expect(await stream.next()).toMatchObject({ type: "delta" });
    }
    await stream.reader.cancel();
    expect(await nextOf(connector, "inference.cancel")).toMatchObject({
      id: b.requestId,
      payload: { reason: "client_disconnected" },
    });
  });

  it("sends inference.cancel when the caller aborts its request (request.signal)", async () => {
    const connector = await readyConnector();
    const b = body();
    const controller = new AbortController();
    await enqueue(b, { signal: controller.signal });
    await nextOf(connector, "inference.request");
    controller.abort();
    expect(await nextOf(connector, "inference.cancel")).toMatchObject({
      id: b.requestId,
      payload: { reason: "client_disconnected" },
    });
  });

  it("stops a running and a queued request on POST /cancel, before their first token", async () => {
    const connector = await readyConnector();
    const output = { format: "openai-json", publicModel: "m" } as const;
    const [running, queued] = [body({ output }), body({ output })];
    const answers = [enqueue(running), enqueue(queued)];
    await nextOf(connector, "inference.request");
    await eventually(async () => {
      expect((await state()).queue).toEqual({ inFlight: 1, waiting: 1 });
    });
    for (const { requestId } of [queued, running]) {
      const init = { method: "POST", body: JSON.stringify({ requestId }) };
      expect((await stub().fetch("https://hub/cancel", init)).status).toBe(204);
    }
    expect(await nextOf(connector, "inference.cancel")).toMatchObject({
      id: running.requestId,
      payload: { reason: "client_disconnected" },
    });
    expect((await Promise.all(answers)).map((r) => r.status)).toEqual([499, 499]);
    expect((await state()).queue).toEqual({ inFlight: 0, waiting: 0 });
  });

  it("refuses a bad /cancel body", async () => {
    for (const b of ["{oops", "{}"]) {
      const res = await stub().fetch("https://hub/cancel", { method: "POST", body: b });
      expect(res.status).toBe(400);
    }
  });

  it("ignores late frames for a cancelled request", async () => {
    const connector = await readyConnector();
    const first = body();
    const stream = events(await enqueue(first));
    await nextOf(connector, "inference.request");
    await stream.next();
    await stream.reader.cancel();
    await nextOf(connector, "inference.cancel");
    connector.send(frame("inference.delta", { content: "late" }, { id: first.requestId }));
    connector.send(
      frame(
        "inference.done",
        {
          finishReason: "cancelled",
          usage: { promptTokens: 0, completionTokens: 0 },
          timings: { totalMs: 1 },
        },
        { id: first.requestId },
      ),
    );
    const second = body();
    const res = await enqueue(second);
    expect(await nextOf(connector, "inference.request")).toMatchObject({ id: second.requestId });
    connector.send(
      frame(
        "inference.error",
        { code: "ENGINE_ERROR", message: "x", retryable: false },
        { id: second.requestId },
      ),
    );
    expect((await events(res).rest()).map((e) => e.type)).toEqual(["start", "error"]);
  });

  it("fails running and queued requests with NODE_DISCONNECTED when the socket closes", async () => {
    const connector = await readyConnector();
    const running = events(await enqueue(body()));
    const queued = events(await enqueue(body()));
    await nextOf(connector, "inference.request");
    connector.ws.close(1000, "bye");
    const disconnected = { type: "error", code: "NODE_DISCONNECTED", retryable: true };
    expect((await running.rest()).at(-1)).toMatchObject(disconnected);
    expect(await queued.rest()).toMatchObject([disconnected]);
  });
});

describe("DurableHubClient", () => {
  it("returns the hub's stream untouched", async () => {
    const connector = await readyConnector();
    const b = body();
    const stream = await new DurableHubClient(env).enqueue(b);
    expect(stream.contentType).toBe("text/event-stream; charset=utf-8");
    await nextOf(connector, "inference.request");
    connector.send(
      frame(
        "inference.error",
        { code: "ENGINE_ERROR", message: "x", retryable: false },
        { id: b.requestId },
      ),
    );
    const text = await new Response(stream.body).text();
    expect(text).toContain("event: error");
  });

  it("maps a rejection to the public error with Retry-After", async () => {
    const error = await new DurableHubClient(env).enqueue(body()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: "node_offline", httpStatus: 503 });

    await readyConnector();
    const apiKeyId = crypto.randomUUID();
    await new DurableHubClient(env).enqueue(body({ apiKeyId, rpmLimit: 1 }));
    const limited = await new DurableHubClient(env)
      .enqueue(body({ apiKeyId, rpmLimit: 1 }))
      .catch((e: unknown) => e);
    expect(limited).toMatchObject({ code: "rate_limited", httpStatus: 429 });
    expect((limited as AppError).retryAfterSec).toBeGreaterThan(50);
  });

  it("turns a PROTOCOL_ERROR rejection into a plain 500", async () => {
    await readyConnector();
    const bad = body({ messages: [] });
    const error = await new DurableHubClient(env).enqueue(bad).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "internal", httpStatus: 500 });
  });
});

describe("Retry-After", () => {
  it("is set by the error middleware from AppError.retryAfterSec", async () => {
    const app = createApp();
    // Outside /api and /v1: this checks the header, not auth.
    app.get("/test-retry", () => {
      throw new AppError({
        code: "queue_full",
        httpStatus: 503,
        message: "busy",
        retryAfterSec: 10,
      });
    });
    const res = await app.request("https://llm-hub.test/test-retry", {}, env);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("10");
  });
});
