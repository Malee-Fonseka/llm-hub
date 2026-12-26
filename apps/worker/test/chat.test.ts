import {
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { createApp } from "../src/app.js";
import { conversations, messages, models, presets, requestLogs } from "../src/db/schema.js";
import { ChatRepository } from "../src/repositories/chat.js";
import { CHAT_BODY_MAX_CHARS, MESSAGE_MAX } from "../src/routes/api/chat-fields.js";
import { MESSAGES_PER_PAGE } from "../src/services/chat.js";
import type { ChatMessageRecord, ConversationRecord } from "../src/services/ports.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { callV1 } from "./api-key-helpers.js";
import { db, resetChatTables } from "./db-helpers.js";
import { eventually, frame, type TestConnector } from "./node-helpers.js";
import { endV1, nextOf, play, QWEN, ready, resetV1, stub } from "./v1-helpers.js";

let session = "";
const logged: string[] = [];

beforeEach(async () => {
  await resetV1();
  await resetChatTables();
  await addAdmin();
  session = await newSession(true);
  logged.length = 0;
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  await endV1();
});

async function call(
  method: string,
  path: string,
  body?: unknown,
  { app = createApp(), signal }: { app?: ReturnType<typeof createApp>; signal?: AbortSignal } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`${API_BASE}/api/conversations${path}`, {
      method,
      headers: apiHeaders(session),
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    }),
    env,
    ctx,
  );
  if (!res.ok) await waitOnExecutionContext(ctx);
  return res;
}

interface Opened {
  conversation: ConversationRecord;
  messages: ChatMessageRecord[];
  nextCursor: string | null;
}
const createNew = async (body: object = {}) => {
  const res = await call("POST", "", { model: "chat-default", ...body });
  expect(res.status).toBe(201);
  return res.json<ConversationRecord>();
};
/** With a title from the owner, so the hub does not ask the model for one. */
const create = async (body: object = {}) => {
  const { id } = await createNew(body);
  return (await call("PATCH", `/${id}`, { title: "TITLE-TEXT" })).json<ConversationRecord>();
};
const open = async (id: string, query = "") => (await call("GET", `/${id}${query}`)).json<Opened>();
const send = (id: string, content: string, extra: object = {}, signal?: AbortSignal) =>
  call("POST", `/${id}/messages`, { content, ...extra }, signal === undefined ? {} : { signal });

/** The chat once the hub has stored `n` messages. */
const settled = (id: string, n: number) =>
  eventually(async () => {
    const chat = await open(id);
    expect(chat.messages).toHaveLength(n);
    return chat;
  });

/** Sends a message and lets the model answer. */
async function exchange(connector: TestConnector, id: string, content: string, answer: string) {
  const sent = send(id, content);
  const request = await play(connector, { content: answer });
  await (await sent).text();
  return request;
}

const errorCode = async (res: Response) =>
  (await res.json<{ error: { code: string } }>()).error.code;

describe("chats", () => {
  it("are created, renamed, pinned and deleted with their messages", async () => {
    const chat = await createNew();
    expect(chat).toMatchObject({
      title: "New chat",
      model: "chat-default",
      presetId: null,
      pinned: false,
    });
    const changed = await call("PATCH", `/${chat.id}`, { title: " Trip ", pinned: true });
    // Not newer: only messages move a chat in the list.
    expect(await changed.json()).toEqual({ ...chat, title: "Trip", pinned: true });

    await db().insert(messages).values({
      id: uuidV7IdGen.newId(),
      conversationId: chat.id,
      role: "user",
      content: "x",
      status: "complete",
      createdAt: 1,
    });
    expect((await call("DELETE", `/${chat.id}`)).status).toBe(204);
    expect(await db().select().from(messages)).toEqual([]);
    for (const [method, path, body] of [
      ["GET", "", undefined],
      ["PATCH", "", { pinned: false }],
      ["DELETE", "", undefined],
      ["POST", "/messages", { content: "x" }],
      ["POST", "/regenerate", {}],
      ["POST", "/edit-last", { content: "x" }],
    ] as const) {
      const res = await call(method, `/${chat.id}${path}`, body);
      expect([method, res.status]).toEqual([method, 404]);
    }
  });

  it("take a preset that exists", async () => {
    const preset = { id: uuidV7IdGen.newId(), name: "P", model: QWEN, createdAt: 1, updatedAt: 1 };
    const unknown = await call("POST", "", { model: QWEN, presetId: preset.id });
    expect(unknown.status).toBe(400);
    await db().insert(presets).values(preset);
    const chat = await create({ presetId: preset.id });
    expect(chat.presetId).toBe(preset.id);
    const other = uuidV7IdGen.newId();
    expect((await call("PATCH", `/${chat.id}`, { presetId: other })).status).toBe(400);
    const without = await call("PATCH", `/${chat.id}`, { presetId: null });
    expect(await without.json()).toMatchObject({ presetId: null });
  });

  it("are listed newest first in pages, with the pinned ones on the first", async () => {
    const chat = (n: number, extra: object = {}) => ({
      id: uuidV7IdGen.newId(),
      title: `Chat ${String(n)}`,
      model: QWEN,
      createdAt: n,
      updatedAt: n,
      ...extra,
    });
    // Two share a time: the page break must not lose one.
    const rows = [chat(1), chat(2), chat(2), chat(3), chat(0, { pinned: true })];
    await db().insert(conversations).values(rows);
    interface List {
      pinned: ConversationRecord[];
      items: ConversationRecord[];
      nextCursor: string | null;
    }
    const first = await (await call("GET", "?limit=2")).json<List>();
    expect(first.pinned.map((c) => c.id)).toEqual([rows[4]?.id]);
    const next = String(first.nextCursor);
    const second = await (await call("GET", `?limit=2&cursor=${next}`)).json<List>();
    expect(second).toMatchObject({ pinned: [], nextCursor: null });
    expect([...first.items, ...second.items].map((c) => c.id)).toEqual(
      [rows[3], rows[2], rows[1], rows[0]].map((c) => c?.id),
    );
  });

  it("are found by title, without wildcards", async () => {
    const base = { model: QWEN, createdAt: 1, updatedAt: 1 };
    await db()
      .insert(conversations)
      .values(
        ["Trip to Kandy", "100% done", "Old trip"].map((title, n) => ({
          ...base,
          id: uuidV7IdGen.newId(),
          title,
          pinned: n === 2,
        })),
      );
    const titles = async (query: string) => {
      const res = await call("POST", "/search", { query });
      return (await res.json<{ items: ConversationRecord[] }>()).items.map((c) => c.title).sort();
    };
    expect(await titles("TRIP")).toEqual(["Old trip", "Trip to Kandy"]);
    expect(await titles("%")).toEqual(["100% done"]);
    expect(await titles("QUERY-TEXT")).toEqual([]);
    expect(logged.join("\n")).not.toMatch(/trip|kandy/i);
  });

  it("open with the newest messages, and the older ones on request", async () => {
    const chat = await create();
    const ids = Array.from({ length: MESSAGES_PER_PAGE + 3 }, () => uuidV7IdGen.newId());
    const rows = ids.map((id) => ({
      id,
      conversationId: chat.id,
      role: "user" as const,
      content: "x",
      status: "complete" as const,
      createdAt: 1,
    }));
    const [first, ...rest] = Array.from({ length: Math.ceil(rows.length / 10) }, (_, n) =>
      db()
        .insert(messages)
        .values(rows.slice(n * 10, n * 10 + 10)),
    );
    if (first === undefined) throw new Error("no rows");
    await db().batch([first, ...rest]);
    const newest = await open(chat.id);
    expect(newest.messages.map((m) => m.id)).toEqual(ids.slice(3));
    expect(newest.nextCursor).toBe(ids[3]);
    const older = await open(chat.id, `?cursor=${String(newest.nextCursor)}`);
    expect(older.messages.map((m) => m.id)).toEqual(ids.slice(0, 3));
    expect(older.nextCursor).toBeNull();
  });

  it.each<[string, string, object]>([
    ["POST", "", { model: "not a name!" }],
    ["POST", "", { model: QWEN, title: "x" }],
    ["PATCH", "/ID", {}],
    ["PATCH", "/ID", { title: "  " }],
    ["PATCH", "/ID", { title: "x".repeat(65) }],
    ["POST", "/search", { query: "" }],
    ["POST", "/ID/messages", { content: " \n" }],
    ["POST", "/ID/messages", { content: "x".repeat(MESSAGE_MAX + 1) }],
    ["POST", "/ID/messages", { content: "x", params: { temperature: 3 } }],
    ["POST", "/ID/messages", { content: "x", params: { seed: 3 } }],
    ["POST", "/ID/edit-last", { content: " " }],
    ["POST", "/ID/regenerate", { content: "x" }],
  ])("refuse %s %s with a bad body", async (method, path, body) => {
    const res = await call(method, path.replace("ID", uuidV7IdGen.newId()), body);
    expect([res.status, await errorCode(res)]).toEqual([400, "validation_failed"]);
  });

  it("refuse a message with too large a body", async () => {
    const chat = await create();
    const body = JSON.stringify({ content: "x" }).padEnd(CHAT_BODY_MAX_CHARS + 1);
    const res = await call("POST", `/${chat.id}/messages`, body);
    expect([res.status, await errorCode(res)]).toEqual([400, "validation_failed"]);
    expect((await open(chat.id)).messages).toEqual([]);
  });
});

describe("sending a message", () => {
  it("stores it first, streams the answer and stores that too", async () => {
    const connector = await ready();
    const chat = await create();
    const sent = send(chat.id, "PROMPT-TEXT");
    const { id: requestId, payload } = await nextOf(connector, "inference.request");
    // Stored before the model was asked.
    expect((await open(chat.id)).messages).toMatchObject([
      { role: "user", content: "PROMPT-TEXT", status: "complete", stats: null },
    ]);
    expect(payload).toMatchObject({
      model: QWEN,
      messages: [{ role: "user", content: "PROMPT-TEXT" }],
      options: { maxTokens: 1024, numCtx: 4096, think: false },
    });

    const res = await sent;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    connector.send(frame("inference.delta", { reasoning: "THOUGHT-TEXT" }, { id: requestId }));
    connector.send(frame("inference.delta", { content: "ANSWER-TEXT" }, { id: requestId }));
    const done = {
      finishReason: "stop",
      usage: { promptTokens: 12, completionTokens: 3 },
      timings: { totalMs: 5, evalMs: 100 },
    };
    connector.send(frame("inference.done", done, { id: requestId }));
    const text = await res.text();

    const after = await settled(chat.id, 2);
    const answer = after.messages[1];
    expect(answer).toMatchObject({
      role: "assistant",
      content: "ANSWER-TEXT",
      reasoning: "THOUGHT-TEXT",
      model: QWEN,
      status: "complete",
      truncated: false,
      requestId,
      stats: {
        httpStatus: 200,
        errorCode: null,
        promptTokens: 12,
        completionTokens: 3,
        tokensPerSec: 30,
      },
    });
    const events = text.replaceAll(": waiting\n\n", ""); // there on a slow machine
    expect(events.split("\n\n").map((block) => block.split("\n")[0])).toEqual([
      "event: start",
      "event: delta",
      "event: delta",
      "event: done",
      "",
    ]);
    expect(text).toContain(`"messageId":"${String(answer?.id)}"`);
    expect(after.conversation.updatedAt).toBe(answer?.createdAt);
    expect(await db().select().from(requestLogs)).toMatchObject([
      { id: requestId, source: "chat", requestedModel: "chat-default", model: QWEN, appId: null },
    ]);
    expect(logged.join("\n")).not.toMatch(/PROMPT-TEXT|ANSWER-TEXT|THOUGHT/);
  });

  it("sends the chat so far, but not the thinking", async () => {
    const connector = await ready();
    const chat = await create();
    await exchange(connector, chat.id, "one", "two");
    await settled(chat.id, 2);
    const { payload } = await exchange(connector, chat.id, "three", "four");
    expect(payload.messages).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ]);
    await settled(chat.id, 4);
  });

  it("takes each setting from the request, then the preset, then the model", async () => {
    const connector = await ready();
    const preset = { id: uuidV7IdGen.newId(), name: "P", model: QWEN, createdAt: 1, updatedAt: 1 };
    await db()
      .insert(presets)
      .values({
        ...preset,
        systemPrompt: "PRESET-TEXT",
        params: { temperature: 0.2, max_tokens: 100, think: true },
      });
    await db()
      .update(models)
      .set({ defaultParams: { temperature: 1, top_p: 0.9, seed: 7 }, systemPrompt: "MODEL-TEXT" })
      .where(eq(models.name, QWEN));
    const chat = await create({ presetId: preset.id });
    const sent = send(chat.id, "PROMPT-TEXT", { params: { max_tokens: 50 } });
    const first = await play(connector, { content: "x" });
    await (await sent).text();
    expect(first.payload).toMatchObject({
      messages: [{ role: "system", content: "PRESET-TEXT" }, { role: "user" }],
      options: { temperature: 0.2, topP: 0.9, seed: 7, maxTokens: 50, think: true },
    });

    await settled(chat.id, 2);
    await call("PATCH", `/${chat.id}`, { presetId: null });
    await db()
      .update(models)
      .set({ capabilities: ["completion"] });
    // A model that cannot think is not asked to, and the limit of the model still holds.
    const params = { think: true, max_tokens: 9999 };
    const again = send(chat.id, "PROMPT-TEXT", { model: QWEN, params });
    const second = await play(connector, { content: "x" });
    await (await again).text();
    expect(second.payload.messages).toMatchObject([{ content: "MODEL-TEXT" }, {}, {}, {}]);
    expect(second.payload.options).toMatchObject({ temperature: 1, maxTokens: 1024, think: false });
    await settled(chat.id, 4);
  });

  it("says when older messages were left out, also after a reload", async () => {
    const connector = await ready();
    const chat = await create();
    await exchange(connector, chat.id, "x".repeat(12_000), "ok");
    await settled(chat.id, 2);
    const sent = send(chat.id, "And now?");
    const { payload } = await play(connector, { content: "y" });
    expect(payload.messages).toEqual([{ role: "user", content: "And now?" }]);
    expect(await (await sent).text()).toContain('"truncated":true');
    expect((await settled(chat.id, 4)).messages.map((m) => m.truncated)).toEqual([
      false,
      true, // too long by itself
      false,
      true,
    ]);
  });

  it("goes before waiting API requests", async () => {
    const connector = await ready();
    const [running, waiting] = [await create(), await create()];
    const first = send(running.id, "first");
    const { id } = await nextOf(connector, "inference.request");
    const api = { apiKeyId: undefined, priority: "api" as const };
    const body = {
      requestId: crypto.randomUUID(),
      model: QWEN,
      messages: [{ role: "user", content: "API-TEXT" }],
      options: { maxTokens: 1, numCtx: 4096 },
      keepAlive: "5m",
      output: { format: "events" },
      ...api,
    };
    const init = { method: "POST", body: JSON.stringify(body) };
    const fromApi = await stub().fetch("https://hub/enqueue", init);
    const second = await send(waiting.id, "CHAT-TEXT");
    const payload = { finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1 } };
    connector.send(frame("inference.done", { ...payload, timings: { totalMs: 1 } }, { id }));
    await (await first).text();
    expect((await play(connector, { content: "a" })).payload.messages).toMatchObject([
      { content: "CHAT-TEXT" },
    ]);
    await second.text();
    expect((await play(connector, { content: "b" })).payload.messages).toMatchObject([
      { content: "API-TEXT" },
    ]);
    await fromApi.text();
  });
});

describe("an answer that does not finish", () => {
  it("keeps what was written when the owner stops it", async () => {
    const connector = await ready();
    const chat = await create();
    const res = await send(chat.id, "PROMPT-TEXT");
    const { id } = await nextOf(connector, "inference.request");
    const reader = res.body?.getReader();
    await reader?.read(); // start
    connector.send(frame("inference.delta", { content: "ANSWER-TEXT" }, { id }));
    await reader?.read();
    await reader?.cancel();
    expect((await nextOf(connector, "inference.cancel")).id).toBe(id);
    expect((await settled(chat.id, 2)).messages[1]).toMatchObject({
      content: "ANSWER-TEXT",
      status: "cancelled",
      stats: { errorCode: "cancelled" },
    });
    expect(await db().select().from(requestLogs)).toMatchObject([
      { id, source: "chat", status: "cancelled" },
    ]);
  });

  it("is stored as failed, with the reason", async () => {
    const connector = await ready();
    const chat = await create();
    const res = await send(chat.id, "PROMPT-TEXT");
    const { id } = await nextOf(connector, "inference.request");
    const payload = { code: "ENGINE_OOM", message: "no memory", retryable: false };
    connector.send(frame("inference.error", payload, { id }));
    const text = await res.text();
    const answer = (await settled(chat.id, 2)).messages[1];
    expect(answer).toMatchObject({ content: "", reasoning: null, status: "error" });
    expect(answer?.stats?.errorCode).toBeTruthy();
    expect(await db().select().from(requestLogs)).toMatchObject([
      { id, source: "chat", status: "error" },
    ]);
    expect(text).toContain(`event: error\ndata: {"code":"${String(answer?.stats?.errorCode)}"`);
  });

  it("is dropped when the chat was deleted, but the request is still logged", async () => {
    const connector = await ready();
    const chat = await create();
    const res = await send(chat.id, "PROMPT-TEXT");
    const { id } = await nextOf(connector, "inference.request");
    await call("DELETE", `/${chat.id}`);
    connector.send(frame("inference.delta", { content: "x" }, { id }));
    const usage = { promptTokens: 1, completionTokens: 1 };
    const payload = { finishReason: "stop", usage, timings: { totalMs: 1 } };
    connector.send(frame("inference.done", payload, { id }));
    await res.text();
    await eventually(async () => {
      expect(await db().select().from(requestLogs)).toMatchObject([{ id, status: "ok" }]);
    });
    expect(await db().select().from(messages)).toEqual([]);
    expect(logged.join("\n")).not.toContain("usage.write_failed");
  });
});

describe("a message the PC cannot answer", () => {
  it("is kept when the PC is offline or paused, and the request is logged", async () => {
    const chat = await create();
    const offline = await send(chat.id, "one");
    expect([offline.status, await errorCode(offline)]).toEqual([503, "node_offline"]);
    await ready();
    await runInDurableObject(stub(), (_i, ctx) => ctx.storage.put("paused", true));
    const paused = await send(chat.id, "two");
    expect([paused.status, await errorCode(paused)]).toEqual([503, "node_paused"]);
    expect((await open(chat.id)).messages.map((m) => m.content)).toEqual(["one", "two"]);
    const rows = await db().select().from(requestLogs).orderBy(requestLogs.at, requestLogs.id);
    expect(rows.map((r) => [r.source, r.errorCode, r.model, r.apiKeyId])).toEqual([
      ["chat", "node_offline", QWEN, null],
      ["chat", "node_paused", QWEN, null],
    ]);
  });

  it.each(["hidden:1b", "gone:1b", "to-hidden", "nope"])(
    "is only logged for %s, which is not served",
    async (model) => {
      const chat = await create({ model });
      const res = await send(chat.id, "PROMPT-TEXT");
      expect([res.status, await errorCode(res)]).toEqual([404, "model_not_found"]);
      expect((await open(chat.id)).messages).toEqual([]);
      expect(await db().select().from(requestLogs)).toMatchObject([
        { source: "chat", requestedModel: model, errorCode: "model_not_found" },
      ]);
    },
  );
});

const texts = (chat: Opened) => chat.messages.map((m) => m.content);
const regenerate = (id: string, body: object = {}) => call("POST", `/${id}/regenerate`, body);
const editLast = (id: string, content: string) => call("POST", `/${id}/edit-last`, { content });

/** A chat with these messages: the owner's, an answer, the owner's, … */
async function chatWith(connector: TestConnector, ...contents: string[]) {
  const chat = await create();
  for (let n = 0; n < contents.length; n += 2) {
    await exchange(connector, chat.id, String(contents[n]), String(contents[n + 1]));
    await settled(chat.id, n + 2);
  }
  return chat;
}

describe("regenerating an answer", () => {
  it("replaces the last one once the new one is there, with other settings", async () => {
    const connector = await ready();
    const chat = await chatWith(connector, "q1", "a1", "q2", "a2");
    const before = await open(chat.id);
    const res = await regenerate(chat.id, { model: "gemma3:1b", params: { temperature: 0 } });
    // The old one stays until then.
    expect(texts(await open(chat.id))).toEqual(["q1", "a1", "q2", "a2"]);
    const { payload } = await play(connector, { content: "better" });
    await res.text();
    expect(payload).toMatchObject({ model: "gemma3:1b", options: { temperature: 0 } });
    expect(payload.messages).toEqual([
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
    ]);
    const after = await eventually(async () => {
      const now = await open(chat.id);
      expect(texts(now)).toEqual(["q1", "a1", "q2", "better"]);
      return now;
    });
    expect(after.messages[3]).toMatchObject({ model: "gemma3:1b", status: "complete" });
    expect(after.messages.slice(0, 3)).toEqual(before.messages.slice(0, 3));
    expect(after.conversation).toEqual(before.conversation);
  });

  it("keeps the old one when the new one gets no text", async () => {
    const connector = await ready();
    const chat = await chatWith(connector, "q", "a");
    const before = await open(chat.id);
    const res = await regenerate(chat.id);
    const { id } = await nextOf(connector, "inference.request");
    connector.send(frame("inference.delta", { reasoning: "THOUGHT-TEXT" }, { id }));
    const failed = { code: "ENGINE_OOM", message: "x", retryable: false };
    connector.send(frame("inference.error", failed, { id }));
    expect(await res.text()).toContain("event: error");
    await eventually(async () => {
      expect(await db().select().from(requestLogs)).toHaveLength(2);
    });
    expect(await open(chat.id)).toEqual(before);
  });

  it("answers a message that never got one", async () => {
    const chat = await create();
    expect((await regenerate(chat.id)).status).toBe(409);
    expect((await send(chat.id, "q")).status).toBe(503);
    const connector = await ready();
    const res = await regenerate(chat.id);
    await play(connector, { content: "a" });
    await res.text();
    expect(texts(await settled(chat.id, 2))).toEqual(["q", "a"]);
  });
});

describe("editing the last message", () => {
  it("replaces it and its answer", async () => {
    const connector = await ready();
    const chat = await chatWith(connector, "q1", "a1", "q2", "a2");
    const res = await editLast(chat.id, "q2 again");
    // Before the model has answered.
    expect(texts(await open(chat.id))).toEqual(["q1", "a1", "q2 again"]);
    const { payload } = await play(connector, { content: "new" });
    await res.text();
    expect(payload.messages).toMatchObject([
      { content: "q1" },
      { content: "a1" },
      { content: "q2 again" },
    ]);
    expect(texts(await settled(chat.id, 4))).toEqual(["q1", "a1", "q2 again", "new"]);
  });

  it("changes nothing when the PC is offline, the model hidden or the chat empty", async () => {
    const connector = await ready();
    const empty = await create();
    expect((await editLast(empty.id, "x")).status).toBe(409);
    const chat = await chatWith(connector, "q", "a");
    const before = await open(chat.id);
    const hidden = await call("POST", `/${chat.id}/edit-last`, {
      content: "x",
      model: "hidden:1b",
    });
    expect(hidden.status).toBe(404);
    await runInDurableObject(stub(), (_i, ctx) => ctx.storage.put("paused", true));
    expect((await editLast(chat.id, "x")).status).toBe(503);
    expect(await open(chat.id)).toEqual(before);
  });

  it("drops an answer to the old text that ends later", async () => {
    const connector = await ready();
    const chat = await create();
    const old = await send(chat.id, "old");
    const { id } = await nextOf(connector, "inference.request");
    const edited = await editLast(chat.id, "new");
    connector.send(frame("inference.delta", { content: "LATE-TEXT" }, { id }));
    const usage = { promptTokens: 1, completionTokens: 1 };
    const done = { finishReason: "stop", usage, timings: { totalMs: 1 } };
    connector.send(frame("inference.done", done, { id }));
    await old.text();
    await play(connector, { content: "right" });
    await edited.text();
    expect(texts(await settled(chat.id, 2))).toEqual(["new", "right"]);
  });
});

describe("one chat in two windows", () => {
  /** A PC that answers every request with "re: " and the question. */
  async function answering() {
    const connector = await ready();
    connector.ws.addEventListener("message", ({ data }) => {
      const { type, id, payload } = JSON.parse(String(data)) as {
        type: string;
        id: string;
        payload: { messages: { content: string }[] };
      };
      if (type !== "inference.request") return;
      const content = `re: ${payload.messages.at(-1)?.content ?? ""}`;
      connector.send(frame("inference.delta", { content }, { id }));
      const usage = { promptTokens: 1, completionTokens: 1 };
      const done = { finishReason: "stop", usage, timings: { totalMs: 1 } };
      connector.send(frame("inference.done", done, { id }));
    });
  }
  /** The statuses of both, once both have ended and the hub has logged them. */
  async function both(...asked: Promise<Response>[]) {
    const before = (await db().select().from(requestLogs)).length;
    const answers = await Promise.all(asked);
    await Promise.all(answers.map((res) => res.text()));
    await eventually(async () => {
      expect(await db().select().from(requestLogs)).toHaveLength(before + asked.length);
    });
    return answers.map((res) => res.status);
  }

  it("answers two messages sent at once", async () => {
    await answering();
    const { id } = await create();
    expect(await both(send(id, "one"), send(id, "two"))).toEqual([200, 200]);
    expect(texts(await settled(id, 4)).sort()).toEqual(["one", "re: one", "re: two", "two"]);
  });

  it("keeps one of two edits, with its answer", async () => {
    await answering();
    const { id } = await create();
    await both(send(id, "old"));
    await settled(id, 2);
    const statuses = await both(editLast(id, "one"), editLast(id, "two"));
    // Refused, unless the second came late enough to edit the first.
    expect([200, 409]).toContain(statuses[0]);
    expect([200, 409]).toContain(statuses[1]);
    expect(statuses).toContain(200);
    const chat = await settled(id, 2);
    expect(["one", "two"]).toContain(texts(chat)[0]);
    expect(texts(chat)[1]).toBe(`re: ${String(texts(chat)[0])}`);
  });

  it("does not lose a message that is sent during an edit", async () => {
    const connector = await ready();
    const chat = await chatWith(connector, "q", "a");
    const sent = { id: "", conversationId: chat.id, content: "SENT-TEXT", createdAt: Date.now() };
    const spy = vi.spyOn(ChatRepository.prototype, "replaceLast");
    spy.mockImplementationOnce(async function (this: ChatRepository, ...args) {
      await this.addUserMessage({ ...sent, id: uuidV7IdGen.newId() });
      return this.replaceLast(...args);
    });
    const late = await editLast(chat.id, "EDITED-TEXT");
    expect([late.status, await errorCode(late)]).toEqual([409, "conflict"]);
    expect(texts(await open(chat.id))).toEqual(["q", "a", "SENT-TEXT"]);
    const { id } = await nextOf(connector, "inference.request");
    expect(await nextOf(connector, "inference.cancel")).toMatchObject({ id });
  });

  it("changes nothing when the message was edited or the chat deleted meanwhile", async () => {
    const connector = await ready();
    const chat = await chatWith(connector, "q", "a");
    const before = await open(chat.id);
    const repo = new ChatRepository(db());
    const by = (conversationId: string) => ({
      id: uuidV7IdGen.newId(),
      conversationId,
      content: "x",
      createdAt: 5,
    });
    const last = before.messages[0]?.id ?? "";
    expect(await repo.replaceLast(uuidV7IdGen.newId(), by(chat.id))).toBe(false);
    const other = await create();
    expect(await repo.replaceLast(last, by(other.id), { from: "TITLE-TEXT", to: "X" })).toBe(false);
    expect(await open(chat.id)).toEqual(before);
    expect((await open(other.id)).conversation).toEqual(other);
  });

  it("replaces an answer once when it is asked for again twice", async () => {
    await answering();
    const { id } = await create();
    await both(send(id, "q"));
    const old = await settled(id, 2);
    expect(await both(regenerate(id), regenerate(id))).toEqual([200, 200]);
    const chat = await open(id);
    expect(texts(chat)).toEqual(["q", "re: q"]);
    expect(chat.messages[1]?.id).not.toBe(old.messages[1]?.id);
  });
});

describe("a chat's title", () => {
  const titleOf = async (id: string) => (await open(id)).conversation.title;

  it("starts as the first words, then comes from the model", async () => {
    const connector = await ready();
    const chat = await createNew();
    const sent = send(chat.id, "How do I  cook\nrice?");
    const first = await play(connector, { content: "Boil it." });
    expect(first.payload).toMatchObject({ options: { numCtx: 4096 } });
    await (await sent).text();
    const request = await nextOf(connector, "inference.request");
    expect(await titleOf(chat.id)).toBe("How do I cook rice?");
    expect(request.payload).toMatchObject({
      model: QWEN,
      options: { numCtx: 4096, maxTokens: 16, think: false },
    });
    const { id } = request;
    connector.send(frame("inference.delta", { content: '"Cooking Rice."' }, { id }));
    const usage = { promptTokens: 1, completionTokens: 4 };
    const done = { finishReason: "stop", usage, timings: { totalMs: 1 } };
    connector.send(frame("inference.done", done, { id }));
    await eventually(async () => {
      expect(await titleOf(chat.id)).toBe("Cooking Rice");
    });
    const { conversation } = await settled(chat.id, 2);
    expect(conversation.updatedAt).toBe((await open(chat.id)).messages[0]?.createdAt);
    await eventually(async () => {
      const rows = await db().select().from(requestLogs).orderBy(requestLogs.id);
      expect(rows.map((r) => [r.source, r.status])).toEqual([
        ["chat", "ok"],
        ["system", "ok"],
      ]);
    });
    // Only once: the next request is the next message.
    const { payload } = await exchange(connector, chat.id, "And pasta?", "Same.");
    expect(payload.messages).toMatchObject([{}, {}, { content: "And pasta?" }]);
    expect(logged.join("\n")).not.toMatch(/rice|pasta|boil/i);
  });

  it("stays as the owner typed it while the model was busy", async () => {
    const connector = await ready();
    const chat = await createNew();
    const sent = send(chat.id, "Hello");
    await play(connector, { content: "Hi" });
    await (await sent).text();
    const { id } = await nextOf(connector, "inference.request");
    await call("PATCH", `/${chat.id}`, { title: "TITLE-TEXT" });
    connector.send(frame("inference.delta", { content: "MODEL-TITLE-TEXT" }, { id }));
    const usage = { promptTokens: 1, completionTokens: 1 };
    const done = { finishReason: "stop", usage, timings: { totalMs: 1 } };
    connector.send(frame("inference.done", done, { id }));
    await eventually(async () => {
      expect(await db().select().from(requestLogs)).toHaveLength(2);
    });
    expect(await titleOf(chat.id)).toBe("TITLE-TEXT");
  });

  it("stays the first words when the model fails, and is asked for only once", async () => {
    const connector = await ready();
    const chat = await createNew();
    for (const content of ["", "Hi"]) {
      const res = await (content === "" ? send(chat.id, "Hello") : regenerate(chat.id));
      const { id } = await nextOf(connector, "inference.request");
      const failed = { code: "ENGINE_ERROR", message: "x", retryable: false };
      if (content === "") connector.send(frame("inference.error", failed, { id }));
      else {
        connector.send(frame("inference.delta", { content }, { id }));
        const usage = { promptTokens: 1, completionTokens: 1 };
        const done = { finishReason: "stop", usage, timings: { totalMs: 1 } };
        connector.send(frame("inference.done", done, { id }));
      }
      await res.text();
      await settled(chat.id, 2);
    }
    // No title request after the failed answer, one after the good one; that one fails too.
    const { id, payload } = await nextOf(connector, "inference.request");
    expect(payload).toMatchObject({ options: { maxTokens: 16 } });
    const failed = { code: "ENGINE_ERROR", message: "x", retryable: false };
    connector.send(frame("inference.error", failed, { id }));
    await eventually(async () => {
      expect(await db().select().from(requestLogs)).toHaveLength(3);
    });
    expect(await titleOf(chat.id)).toBe("Hello");

    for (const [n, content] of ["second", "third"].entries()) {
      const next = await exchange(connector, chat.id, content, "ok");
      expect(next.payload).toMatchObject({ options: { maxTokens: 1024 } });
      await settled(chat.id, 4 + 2 * n);
    }
  });

  it("follows an edited first message", async () => {
    const connector = await ready();
    const chat = await createNew();
    const res = await send(chat.id, "Frist");
    await nextOf(connector, "inference.request");
    await res.body?.cancel();
    await settled(chat.id, 2);
    const edited = await editLast(chat.id, "First");
    expect(await titleOf(chat.id)).toBe("First");
    await edited.body?.cancel();
    await settled(chat.id, 2);
  });
});

it("an API key does not open the chats", async () => {
  const res = await callV1(createApp(), "/api/conversations", "lh_whatever", {});
  expect(res.status).toBe(401);
});
