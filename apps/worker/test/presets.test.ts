import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { conversations, messages, presets } from "../src/db/schema.js";
import type { ConversationRecord, PresetRecord } from "../src/services/ports.js";
import { PRESETS_MAX } from "../src/services/presets.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db, resetChatTables } from "./db-helpers.js";
import { eventually } from "./node-helpers.js";
import { endV1, play, QWEN, ready, resetV1 } from "./v1-helpers.js";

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

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const ctx = createExecutionContext();
  const init = {
    method,
    headers: apiHeaders(session),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  const res = await createApp().fetch(new Request(`${API_BASE}/api${path}`, init), env, ctx);
  if (!res.ok) await waitOnExecutionContext(ctx);
  return res;
}
const failure = async (res: Response) =>
  [res.status, (await res.json<{ error: { code: string } }>()).error.code] as const;

const NO_ID = "0193b7f2-6c1e-7a3b-8c4d-0000000000ff";
const FULL = {
  name: "Reviewer",
  model: "chat-default",
  systemPrompt: "PRESET-TEXT",
  params: { temperature: 0.2, top_p: 0.5, max_tokens: 100, think: true },
};
const create = async (body: object = FULL) => {
  const res = await call("POST", "/presets", body);
  expect(res.status).toBe(201);
  return res.json<PresetRecord>();
};
const list = async () =>
  (await (await call("GET", "/presets")).json<{ items: PresetRecord[] }>()).items;

describe("presets", () => {
  it("are created, listed by name, changed and deleted", async () => {
    const full = await create();
    expect(full).toMatchObject(FULL);
    // A model that is not there now is allowed.
    const small = await create({ name: " a small one ", model: "not-installed:1b" });
    expect(small).toMatchObject({ name: "a small one", systemPrompt: null, params: {} });
    expect(await list()).toEqual([small, full]);

    const res = await call("PATCH", `/presets/${full.id}`, { params: { think: false } });
    const changed = await res.json<PresetRecord>();
    expect(changed).toEqual({ ...full, params: { think: false }, updatedAt: changed.updatedAt });
    expect(changed.updatedAt).toBeGreaterThanOrEqual(full.updatedAt);
    const cleared = await call("PATCH", `/presets/${full.id}`, {
      systemPrompt: null,
      name: "Reviewer",
    });
    expect(await cleared.json()).toMatchObject({ name: "Reviewer", systemPrompt: null });

    expect((await call("DELETE", `/presets/${full.id}`)).status).toBe(204);
    expect(await list()).toEqual([small]);
    expect(await failure(await call("DELETE", `/presets/${full.id}`))).toEqual([404, "not_found"]);
    const gone = await call("PATCH", `/presets/${full.id}`, { name: "x" });
    expect(await failure(gone)).toEqual([404, "not_found"]);
  });

  it("have a name of their own", async () => {
    const first = await create();
    expect(await failure(await call("POST", "/presets", FULL))).toEqual([409, "conflict"]);
    const second = await create({ ...FULL, name: "Other" });
    const taken = await call("PATCH", `/presets/${second.id}`, { name: first.name });
    expect(await failure(taken)).toEqual([409, "conflict"]);
    expect((await list()).map((p) => p.name)).toEqual(["Other", "Reviewer"]);
  });

  it(`are at most ${String(PRESETS_MAX)}`, async () => {
    const rows = Array.from({ length: PRESETS_MAX }, (_, n) => ({
      id: crypto.randomUUID(),
      name: `p${String(n)}`,
      model: QWEN,
      createdAt: 1,
      updatedAt: 1,
    }));
    for (let n = 0; n < rows.length; n += 10) {
      await db()
        .insert(presets)
        .values(rows.slice(n, n + 10));
    }
    expect(await failure(await call("POST", "/presets", FULL))).toEqual([409, "conflict"]);
    await db().delete(presets).where(eq(presets.name, "p0"));
    await create();
  });

  it.each<[string, string, object]>([
    ["POST", "", { model: QWEN }],
    ["POST", "", { ...FULL, name: " " }],
    ["POST", "", { ...FULL, name: "x".repeat(65) }],
    ["POST", "", { ...FULL, model: "not a name!" }],
    ["POST", "", { ...FULL, systemPrompt: "x".repeat(8001) }],
    ["POST", "", { ...FULL, params: { temperature: 3 } }],
    ["POST", "", { ...FULL, params: { seed: 1 } }],
    ["PATCH", `/${NO_ID}`, {}],
    ["PATCH", `/${NO_ID}`, { id: NO_ID }],
  ])("refuse %s %s with a bad body (%#)", async (method, path, body) => {
    const res = await call(method, `/presets${path}`, body);
    expect(await failure(res)).toEqual([400, "validation_failed"]);
  });

  it("change the next answer of a chat, which outlives its preset", async () => {
    const connector = await ready();
    const preset = await create();
    const made = await call("POST", "/conversations", { model: QWEN, presetId: preset.id });
    const { id } = await made.json<ConversationRecord>();
    await call("PATCH", `/conversations/${id}`, { title: "Mine" });
    const next = async () => {
      const res = await call("POST", `/conversations/${id}/messages`, { content: "Hi" });
      const { payload } = await play(connector, { content: "ok" });
      await res.text();
      return payload;
    };
    expect(await next()).toMatchObject({
      messages: [{ role: "system", content: "PRESET-TEXT" }, { role: "user" }],
      options: { temperature: 0.2, topP: 0.5, maxTokens: 100, think: true },
    });
    const changes = { systemPrompt: "CHANGED", params: {} };
    await call("PATCH", `/presets/${preset.id}`, changes);
    const second = await next();
    expect(second.messages).toMatchObject([{ content: "CHANGED" }, {}, {}, {}]);
    expect(second.options).toMatchObject({ maxTokens: 1024, think: false });
    await call("DELETE", `/presets/${preset.id}`);
    expect(await db().select().from(conversations)).toMatchObject([{ id, presetId: null }]);
    expect((await next()).messages).toMatchObject([{ role: "user" }, {}, {}, {}, {}]);
    await eventually(async () => {
      expect(await db().select().from(messages)).toHaveLength(6);
    });
    expect(logged.join("\n")).not.toMatch(/PRESET-TEXT|CHANGED|Reviewer/);
  });
});
