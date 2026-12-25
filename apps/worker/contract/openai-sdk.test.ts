import OpenAI from "openai";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { keyUsageMonthly } from "../src/db/schema.js";
import { usageMonth } from "../src/services/usage.js";
import { FakeNode } from "./fake-node.js";
import { ALIAS, MODEL, OTHER_MODEL, startWorker } from "./harness.js";

// Contract test (task 3.9, ADR-008): the official OpenAI SDK against the real Worker over HTTP,
// with the owner's PC played by `FakeNode`. What matters here is what the SDK makes of our
// answers; the details of `/v1` are tested in `test/v1.test.ts`.

const DAY_MS = 24 * 60 * 60 * 1000;
const PIECES = ["Hel", "lo ", "wörld ", "👋🏽", " €5"];
const TEXT = PIECES.join("");
const messages = [{ role: "user" as const, content: "Say hello" }];

let worker: Awaited<ReturnType<typeof startWorker>>;
let node: FakeNode;
let openai: OpenAI;
let owner: Record<string, string>;

/** No automatic retries, so that a test sees the first answer. */
const clientFor = (apiKey: string) =>
  new OpenAI({ apiKey, baseURL: new URL("/v1", worker.url).href, maxRetries: 0 });

beforeAll(async () => {
  worker = await startWorker();
  openai = clientFor((await worker.createKey()).key);
  owner = await worker.signIn();
}, 60_000);
afterAll(() => worker.close());

beforeEach(async () => {
  node = await FakeNode.connect(worker.url, worker.nodeToken);
});
afterEach(() => node.drop());

/** The SDK's error for a call that must fail. */
async function failure(call: Promise<unknown>): Promise<InstanceType<typeof OpenAI.APIError>> {
  const error: unknown = await call.then(
    () => new Error("the call succeeded"),
    (reason: unknown) => reason,
  );
  if (error instanceof OpenAI.APIError) return error;
  throw error;
}

const ask = (client: OpenAI, model = ALIAS) => client.chat.completions.create({ model, messages });

describe("models", () => {
  it("lists models and aliases", async () => {
    const ids: string[] = [];
    for await (const model of openai.models.list()) ids.push(model.id);
    expect(ids.sort()).toEqual([ALIAS, OTHER_MODEL, MODEL].sort());
  });
});

describe("a normal answer", () => {
  it("is a chat completion with usage", async () => {
    const call = openai.chat.completions.create({
      model: ALIAS,
      messages: [{ role: "system", content: "Be brief." }, ...messages],
      max_completion_tokens: 50,
      temperature: 0.2,
      stop: ["END"],
    });
    const request = await node.answer(...PIECES);
    const completion = await call;

    expect(request.payload).toMatchObject({
      model: MODEL,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Say hello" },
      ],
      options: { maxTokens: 50, temperature: 0.2, stop: ["END"] },
    });
    expect(completion.object).toBe("chat.completion");
    expect(completion.id).toMatch(/^chatcmpl-/);
    expect(completion.model).toBe(ALIAS);
    expect(completion.choices).toHaveLength(1);
    expect(completion.choices[0]).toMatchObject({
      index: 0,
      message: { role: "assistant", content: TEXT },
      finish_reason: "stop",
    });
    expect(completion.usage).toMatchObject({
      prompt_tokens: 12,
      completion_tokens: 3,
      total_tokens: 15,
    });
  });
});

describe("an alias with the name of an OpenAI model", () => {
  it.each(["gpt-4o-mini", "gpt-4.1-mini"])("is answered by the owner's model: %s", async (name) => {
    const address = new URL(`/api/aliases/${name}`, worker.url);
    const body = JSON.stringify({ modelName: OTHER_MODEL });
    const set = await fetch(address, { method: "PUT", headers: owner, body });
    expect(set.status).toBe(200);

    const call = ask(openai, name);
    const request = await node.answer("Hi");
    expect(request.payload).toMatchObject({ model: OTHER_MODEL });
    expect((await call).model).toBe(name);

    expect((await fetch(address, { method: "DELETE", headers: owner })).status).toBe(204);
  });
});

describe("a streamed answer", () => {
  it("arrives in pieces, in order, with usage when asked for", async () => {
    const call = openai.chat.completions.create({
      model: ALIAS,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    });
    const played = node.answer(...PIECES);
    const chunks = [];
    for await (const chunk of await call) chunks.push(chunk);
    await played;

    const content = chunks.map((c) => c.choices[0]?.delta.content ?? "");
    expect(content.filter((piece) => piece !== "")).toEqual(PIECES);
    expect(new Set(chunks.map((c) => c.id)).size).toBe(1);
    expect(chunks.map((c) => c.choices[0]?.finish_reason).filter(Boolean)).toEqual(["stop"]);
    expect(chunks.at(-1)).toMatchObject({ choices: [], usage: { total_tokens: 15 } });
  });

  it("has no usage unless asked for", async () => {
    const call = openai.chat.completions.create({ model: ALIAS, messages, stream: true });
    const played = node.answer("Hi");
    for await (const chunk of await call) expect(chunk.usage ?? null).toBeNull();
    await played;
  });

  it("is put together by the SDK's own helper", async () => {
    const stream = openai.chat.completions.stream({
      model: ALIAS,
      messages,
      stream_options: { include_usage: true },
    });
    await node.answer(...PIECES);
    const completion = await stream.finalChatCompletion();
    expect(completion.choices[0]).toMatchObject({
      message: { role: "assistant", content: TEXT },
      finish_reason: "stop",
    });
    expect(completion.usage?.total_tokens).toBe(15);
  });

  it("ends with an error when the PC disconnects, not as a short answer", async () => {
    const call = openai.chat.completions.create({ model: ALIAS, messages, stream: true });
    const { id } = await node.nextRequest();
    node.delta(id, "Hel");
    const stream = await call;
    const received: string[] = [];
    const reading = (async () => {
      for await (const chunk of stream) {
        const piece = chunk.choices[0]?.delta.content ?? "";
        if (piece === "") continue;
        received.push(piece);
        await node.drop();
      }
    })();
    expect(await failure(reading)).toMatchObject({ code: "node_disconnected" });
    expect(received).toEqual(["Hel"]);
  });

  it("tells the PC to stop when the caller aborts", async () => {
    const call = openai.chat.completions.create({ model: ALIAS, messages, stream: true });
    const { id } = await node.nextRequest();
    node.delta(id, "Hel");
    const stream = await call;
    for await (const chunk of stream) {
      if (chunk.choices[0]?.delta.content === "Hel") break; // the SDK aborts the request
    }
    // workerd on Windows notices a lost client only at the next write (found in task 3.5).
    const writing = setInterval(() => {
      node.delta(id, "x");
    }, 50);
    try {
      expect((await node.next("inference.cancel")).id).toBe(id);
    } finally {
      clearInterval(writing);
    }
  });
});

describe("errors", () => {
  it("400 for tools, naming the parameter", async () => {
    const error = await failure(
      openai.chat.completions.create({
        model: ALIAS,
        messages,
        tools: [{ type: "function", function: { name: "now", parameters: {} } }],
      }),
    );
    expect(error).toBeInstanceOf(OpenAI.BadRequestError);
    expect(error).toMatchObject({ code: "unsupported_parameter", param: "tools" });
  });

  it("401 for a wrong, revoked or expired key", async () => {
    const revoked = await worker.createKey();
    await worker.revokeKey(revoked.id);
    const weekAgo = Date.now() - 7 * DAY_MS;
    const expired = await worker.createKey({ expiresAt: weekAgo + DAY_MS }, weekAgo);
    const last = revoked.key.endsWith("A") ? "E" : "A";
    const wrong = `${revoked.key.slice(0, -1)}${last}`;

    for (const key of ["sk-not-ours", wrong, revoked.key, expired.key]) {
      const error = await failure(ask(clientFor(key)));
      expect(error).toBeInstanceOf(OpenAI.AuthenticationError);
      expect(error.code).toBe("invalid_api_key");
    }
  });

  it("403 for a model the key may not use", async () => {
    const { key } = await worker.createKey({ allowedModels: [OTHER_MODEL] });
    const error = await failure(ask(clientFor(key)));
    expect(error).toBeInstanceOf(OpenAI.PermissionDeniedError);
    expect(error.code).toBe("model_not_allowed");
  });

  it("404 for an unknown model", async () => {
    const error = await failure(ask(openai, "gpt-nope"));
    expect(error).toBeInstanceOf(OpenAI.NotFoundError);
    expect(error).toMatchObject({ code: "model_not_found", param: "model" });
  });

  it("429 for too many requests, with Retry-After", async () => {
    const { key } = await worker.createKey({ rpmLimit: 1 });
    const client = clientFor(key);
    const first = ask(client);
    await node.answer("Hi");
    await first;
    const error = await failure(ask(client));
    expect(error).toBeInstanceOf(OpenAI.RateLimitError);
    expect(error.code).toBe("rate_limited");
    expect(Number(error.headers?.get("retry-after"))).toBeGreaterThan(0);
  });

  it("429 when the monthly quota is used up", async () => {
    const { key, id } = await worker.createKey({ monthlyTokenQuota: 100 });
    const month = usageMonth(Date.now());
    await worker.db
      .insert(keyUsageMonthly)
      .values({ apiKeyId: id, month, requests: 1, tokens: 100 });
    const error = await failure(ask(clientFor(key)));
    expect(error).toBeInstanceOf(OpenAI.RateLimitError);
    expect(error.code).toBe("quota_exceeded");
  });

  it("503 when the PC is offline", async () => {
    await node.drop();
    // The hub notices the lost connection a moment later; until then the request itself fails.
    await expect
      .poll(async () => (await failure(ask(openai))).code, { timeout: 10_000 })
      .toBe("node_offline");
    const error = await failure(ask(openai));
    expect(error).toBeInstanceOf(OpenAI.InternalServerError);
    expect(error.status).toBe(503);
  });
});
