import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { HubState } from "@llm-hub/protocol";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hubStub } from "../src/adapters/hub.js";
import { createApp } from "../src/app.js";
import { modelAliases, models } from "../src/db/schema.js";
import { AuditRepository } from "../src/repositories/audit.js";
import { LAST_SEEN_REFRESH_MS, planSync, type ModelView } from "../src/services/models.js";
import type { HubClient, ModelRecord } from "../src/services/ports.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db, resetAuthTables, resetServingTables } from "./db-helpers.js";
import { unusedHub } from "./hub-fake.js";
import { closeAll, connect, eventually, frame } from "./node-helpers.js";

type InventoryModel = NonNullable<HubState["inventory"]>["models"][number];

const QWEN: InventoryModel = {
  name: "qwen3:1.7b",
  sizeBytes: 1_400_000_000,
  family: "qwen3",
  parameterSize: "2.0B",
  quantization: "Q4_K_M",
  contextLength: 40_960,
  capabilities: ["completion", "thinking"],
  modifiedAt: 1,
};
const GEMMA: InventoryModel = { name: "gemma3:1b", sizeBytes: 800_000_000, modifiedAt: 1 };
const SLASHED: InventoryModel = { name: "hf.co/user/model:Q4", sizeBytes: 1, modifiedAt: 1 };

let start: number;
let now: number;
let state: HubState;
let token: string;

/** Connected since `start - 1000`, with metrics received just after. */
function online(...installed: InventoryModel[]): HubState {
  return {
    online: true,
    paused: false,
    nodeInfo: {
      nodeId: "test-pc",
      connectorVersion: "0.1.0",
      protocolVersion: 1,
      engine: { name: "ollama", version: "0.40.22" },
      connectedAt: start - 1000,
    },
    metrics: { loaded: [], receivedAt: start },
    inventory: { models: installed },
    queue: { inFlight: 0, waiting: 0 },
    unloadPending: false,
  };
}

const hub: HubClient = { ...unusedHub, state: () => Promise.resolve(state) };
const app = createApp({ hub: () => hub, clock: { now: () => now } });

async function call(
  method: string,
  path: string,
  body?: unknown,
  target = app,
): Promise<{ status: number; json: unknown }> {
  const res = await target.request(
    `${API_BASE}${path}`,
    {
      method,
      headers: apiHeaders(token),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
  const text = await res.text();
  return { status: res.status, json: text === "" ? {} : JSON.parse(text) };
}

interface ListBody {
  online: boolean;
  items: ModelView[];
  nextCursor: null;
}
const list = async () => (await call("GET", "/api/models")).json as ListBody;
const row = async (name: string) =>
  (await db().select().from(models).where(eq(models.name, name)))[0];
const modelPath = (name: string) => `/api/models/${encodeURIComponent(name)}`;

/** `alias.*` and `model.*` audit rows, oldest first. */
async function audited() {
  const rows = await new AuditRepository(db()).list(50);
  return rows
    .filter((r) => /^(alias|model)\./.test(r.action))
    .map(({ action, targetId, details, ip }) => ({ action, targetId, details, ip }))
    .reverse();
}

beforeEach(async () => {
  await resetAuthTables();
  await resetServingTables();
  await addAdmin();
  token = await newSession(true);
  start = Date.now();
  now = start;
  state = online(QWEN, GEMMA);
});

describe("planSync", () => {
  const record = (m: InventoryModel, extra: Partial<ModelRecord> = {}): ModelRecord => ({
    name: m.name,
    installed: true,
    exposed: false,
    displayName: null,
    family: m.family ?? null,
    parameterSize: m.parameterSize ?? null,
    quantization: m.quantization ?? null,
    sizeBytes: m.sizeBytes,
    contextLength: 4096,
    maxOutputTokens: 1024,
    defaultParams: {},
    systemPrompt: null,
    capabilities: m.capabilities ?? null,
    lastSeenAt: 1_000,
    updatedAt: 1_000,
    ...extra,
  });

  it("is empty when nothing changed", () => {
    const rows = [record(QWEN), record(GEMMA)];
    expect(planSync(rows, { models: [QWEN, GEMMA] }, 2_000)).toEqual({
      upsert: [],
      missing: [],
      seen: [],
    });
  });

  it("finds new, changed, returning and missing models", () => {
    const rows = [
      record(QWEN, { sizeBytes: 1 }),
      record(GEMMA, { installed: false }),
      record({ name: "gone:1b", sizeBytes: 1, modifiedAt: 1 }),
      record({ name: "long-gone:1b", sizeBytes: 1, modifiedAt: 1 }, { installed: false }),
    ];
    const plan = planSync(rows, { models: [QWEN, GEMMA, SLASHED, SLASHED] }, 2_000);
    expect(plan.upsert.map((m) => m.name)).toEqual([QWEN.name, GEMMA.name, SLASHED.name]);
    expect(plan.missing).toEqual(["gone:1b"]);
  });

  it("refreshes last_seen_at after an hour, and only while online", () => {
    const due = 1_000 + LAST_SEEN_REFRESH_MS;
    const seen = (at: number | null) =>
      planSync([record(QWEN)], { models: [QWEN] }, at).seen.length;
    expect(seen(due - 1)).toBe(0);
    expect(seen(due)).toBe(1);
    expect(seen(null)).toBe(0);
  });
});

describe("GET /api/models", () => {
  it("adds new models hidden, with the engine's metadata", async () => {
    const body = await list();
    expect(body).toMatchObject({ online: true, nextCursor: null });
    expect(body.items).toEqual([
      expect.objectContaining({
        name: GEMMA.name,
        family: null,
        capabilities: null,
        maxContextLength: null,
      }),
      {
        name: QWEN.name,
        installed: true,
        exposed: false,
        displayName: null,
        family: "qwen3",
        parameterSize: "2.0B",
        quantization: "Q4_K_M",
        sizeBytes: QWEN.sizeBytes,
        contextLength: 4096,
        maxOutputTokens: 1024,
        defaultParams: {},
        systemPrompt: null,
        capabilities: ["completion", "thinking"],
        lastSeenAt: start,
        updatedAt: start,
        loaded: false,
        vramMb: null,
        maxContextLength: 40_960,
      },
    ]);
  });

  it("adds each model once when asked several times at once", async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, list));
    for (const { items } of answers) {
      expect(items.map((m) => m.name)).toEqual([GEMMA.name, QWEN.name]);
    }
    expect(await db().select().from(models)).toHaveLength(2);
  });

  it("keeps a setting that is saved during the update", async () => {
    await list();
    state = online({ ...QWEN, sizeBytes: 7 }, GEMMA);
    await Promise.all([list(), call("PATCH", modelPath(QWEN.name), { exposed: true }), list()]);
    expect(await row(QWEN.name)).toMatchObject({ exposed: true, sizeBytes: 7 });
  });

  it("keeps the owner's settings when the engine's metadata changes", async () => {
    await list();
    const owned = {
      exposed: true,
      displayName: "Qwen",
      contextLength: 8192,
      maxOutputTokens: 2048,
      defaultParams: { temperature: 0.2, think: false },
      systemPrompt: "Be brief.",
    };
    await db().update(models).set(owned).where(eq(models.name, QWEN.name));
    now += 1000;
    state = online({ ...QWEN, quantization: "Q8_0", sizeBytes: 5 }, GEMMA);
    await list();
    expect(await row(QWEN.name)).toMatchObject({
      ...owned,
      quantization: "Q8_0",
      sizeBytes: 5,
      updatedAt: now,
    });
    expect((await row(GEMMA.name))?.updatedAt).toBe(start);
  });

  it("marks a removed model and brings it back as it was", async () => {
    await list();
    await call("PATCH", modelPath(QWEN.name), { exposed: true });
    await call("PUT", "/api/aliases/chat-default", { modelName: QWEN.name });
    state = online(GEMMA);
    expect((await list()).items.find((m) => m.name === QWEN.name)).toMatchObject({
      installed: false,
      exposed: true,
    });
    expect(await db().select().from(modelAliases)).toHaveLength(1);
    state = online(QWEN, GEMMA);
    expect((await list()).items.find((m) => m.name === QWEN.name)).toMatchObject({
      installed: true,
      exposed: true,
    });
  });

  it("marks everything missing for an empty inventory, but nothing for an unknown one", async () => {
    await list();
    state = { ...online(), inventory: null };
    expect((await list()).items.map((m) => m.installed)).toEqual([true, true]);
    state = online();
    expect((await list()).items.map((m) => m.installed)).toEqual([false, false]);
  });

  it("writes nothing while nothing changes, then refreshes last_seen_at hourly", async () => {
    await list();
    const batch = vi.spyOn(env.DB, "batch");
    now += LAST_SEEN_REFRESH_MS - 1;
    await list();
    expect(batch).not.toHaveBeenCalled();
    now += 1;
    await list();
    expect(batch).toHaveBeenCalledTimes(1);
    batch.mockRestore();
    expect(await row(QWEN.name)).toMatchObject({ lastSeenAt: now, updatedAt: start });
  });

  it("merges loaded models, and ignores metrics that are not about now", async () => {
    const loaded = [{ name: QWEN.name, vramMb: 1800 }];
    const qwen = async () => (await list()).items.find((m) => m.name === QWEN.name);

    state = { ...online(QWEN), metrics: { loaded, receivedAt: start } };
    expect(await qwen()).toMatchObject({ loaded: true, vramMb: 1800 });

    // Left over from before the current connection.
    state = { ...online(QWEN), metrics: { loaded, receivedAt: start - 2000 } };
    expect(await qwen()).toMatchObject({ loaded: false, vramMb: null });

    state = { ...online(QWEN), online: false, metrics: { loaded, receivedAt: start } };
    expect(await list()).toMatchObject({ online: false, items: [{ loaded: false }] });
  });

  it("uses the last known inventory offline without calling it a sighting", async () => {
    state = { ...online(QWEN), online: false };
    expect((await list()).items).toMatchObject([
      { name: QWEN.name, installed: true, lastSeenAt: null },
    ]);
  });

  it("survives bad stored JSON", async () => {
    await list();
    await env.DB.prepare(
      `UPDATE models SET default_params = '{"temperature":"hot"}' WHERE name = ?`,
    )
      .bind(QWEN.name)
      .run();
    expect((await list()).items.find((m) => m.name === QWEN.name)?.defaultParams).toEqual({});
  });
});

describe("PATCH /api/models/:name", () => {
  it("exposes and hides, and audits each change once", async () => {
    await list();
    now += 5;
    const res = await call("PATCH", modelPath(QWEN.name), { exposed: true });
    expect(res).toMatchObject({ status: 200, json: { exposed: true, updatedAt: now } });
    await call("PATCH", modelPath(QWEN.name), { exposed: true });
    await call("PATCH", modelPath(QWEN.name), { exposed: false });
    expect((await row(QWEN.name))?.exposed).toBe(false);
    const entry = { action: "model.update", targetId: QWEN.name, ip: "203.0.113.9" };
    expect(await audited()).toEqual([
      { ...entry, details: { exposed: true } },
      { ...entry, details: { exposed: false } },
    ]);
  });

  it("accepts URL-encoded names with slashes", async () => {
    state = online(SLASHED);
    await list();
    expect(modelPath(SLASHED.name)).toContain("%2F");
    expect((await call("PATCH", modelPath(SLASHED.name), { exposed: true })).status).toBe(200);
    expect((await row(SLASHED.name))?.exposed).toBe(true);
  });

  it("stores every setting, and clears the ones that may be empty", async () => {
    await list();
    const settings = {
      exposed: true,
      displayName: "Qwen small",
      contextLength: 40_960, // as much as the PC says the model has
      maxOutputTokens: 40_960,
      defaultParams: { temperature: 2, top_p: 0, seed: -1, think: true },
      systemPrompt: "SECRET-PROMPT",
    };
    const patch = (body: unknown) => call("PATCH", modelPath(QWEN.name), body);
    expect(await patch({ ...settings, displayName: "  Qwen small " })).toMatchObject({
      status: 200,
      json: settings,
    });
    expect(await row(QWEN.name)).toMatchObject(settings);

    // The same values again, in another order: nothing is written or audited.
    now += 5;
    const same = { defaultParams: { think: true, seed: -1, top_p: 0, temperature: 2 } };
    expect((await patch(same)).json).toMatchObject({ updatedAt: now - 5 });
    const cleared = { displayName: null, systemPrompt: null, defaultParams: {} };
    expect((await patch({ ...cleared, exposed: true })).json).toMatchObject({
      ...settings,
      ...cleared,
    });

    const defaultParams = JSON.stringify(settings.defaultParams);
    expect((await audited()).map((a) => a.details)).toEqual([
      { ...settings, defaultParams, systemPrompt: "changed" },
      { displayName: null, defaultParams: "{}", systemPrompt: "cleared" },
    ]);
    expect(JSON.stringify(await audited())).not.toContain("SECRET-PROMPT");
  });

  it.each<[string, unknown, string]>([
    ["a context under 512", { contextLength: 511 }, "contextLength"],
    ["a context over the limit", { contextLength: 131_073 }, "contextLength"],
    ["a context over the model's own", { contextLength: 40_961 }, "contextLength"],
    ["a context under the stored output", { contextLength: 1023 }, "contextLength"],
    ["an output over the stored context", { maxOutputTokens: 4097 }, "maxOutputTokens"],
    ["no output", { maxOutputTokens: 0 }, "maxOutputTokens"],
    ["a broken number", { contextLength: 1024.5 }, "contextLength"],
    ["too hot", { defaultParams: { temperature: 2.1 } }, "defaultParams.temperature"],
    ["top_p over 1", { defaultParams: { top_p: 1.1 } }, "defaultParams.top_p"],
    ["an unknown default", { defaultParams: { topP: 1 } }, "defaultParams"],
    ["an empty name", { displayName: " " }, "displayName"],
    ["a long name", { displayName: "x".repeat(65) }, "displayName"],
    ["a long prompt", { systemPrompt: "x".repeat(8001) }, "systemPrompt"],
    ["an unknown setting", { exposed: true, installed: true }, "(body)"],
  ])("refuses %s", async (_label, body, field) => {
    await list();
    const before = await row(QWEN.name);
    expect(await call("PATCH", modelPath(QWEN.name), body)).toMatchObject({
      status: 400,
      json: { error: { code: "validation_failed", details: { fields: [field] } } },
    });
    expect(await row(QWEN.name)).toEqual(before);
    expect(await audited()).toEqual([]);
  });

  it("lets a model think only if it can, or if that is unknown", async () => {
    const plain = { ...GEMMA, name: "plain:1b", capabilities: ["completion"] };
    state = online(plain, GEMMA);
    await list();
    const think = { defaultParams: { think: true } };
    expect(await call("PATCH", modelPath(plain.name), think)).toMatchObject({
      status: 400,
      json: { error: { details: { fields: ["defaultParams.think"] } } },
    });
    const off = { defaultParams: { think: false } };
    expect((await call("PATCH", modelPath(plain.name), off)).status).toBe(200);
    expect((await call("PATCH", modelPath(GEMMA.name), think)).status).toBe(200);
    // Nothing is known about its context either: only the general limit counts.
    const long = { contextLength: 131_072 };
    expect((await call("PATCH", modelPath(GEMMA.name), long)).status).toBe(200);
  });

  it("refuses unknown models, empty changes and bad names", async () => {
    await list();
    expect(await call("PATCH", modelPath("nope:1b"), { exposed: true })).toMatchObject({
      status: 404,
      json: { error: { code: "not_found" } },
    });
    for (const body of [{}, { exposed: "yes" }, { exposed: null }, []]) {
      expect(await call("PATCH", modelPath(QWEN.name), body)).toMatchObject({
        status: 400,
        json: { error: { code: "validation_failed" } },
      });
    }
    expect((await call("PATCH", "/api/models/bad%20name", { exposed: true })).status).toBe(400);
    expect((await row(QWEN.name))?.exposed).toBe(false);
  });
});

describe("/api/aliases", () => {
  beforeEach(async () => {
    await list();
  });

  it("creates, retargets, lists and deletes", async () => {
    const path = "/api/aliases/chat-default";
    expect(await call("PUT", path, { modelName: QWEN.name })).toEqual({
      status: 200,
      json: { alias: "chat-default", modelName: QWEN.name, updatedAt: now },
    });
    now += 5;
    await call("PUT", path, { modelName: GEMMA.name });
    expect((await call("GET", "/api/aliases")).json).toEqual({
      items: [{ alias: "chat-default", modelName: GEMMA.name, updatedAt: now }],
      nextCursor: null,
    });
    expect((await call("DELETE", path)).status).toBe(204);
    expect((await call("DELETE", path)).status).toBe(404);
    expect((await audited()).map((a) => [a.action, a.targetId, a.details])).toEqual([
      ["alias.set", "chat-default", { model: QWEN.name }],
      ["alias.set", "chat-default", { model: GEMMA.name }],
      ["alias.delete", "chat-default", null],
    ]);
  });

  it("refuses names outside the format", async () => {
    for (const alias of ["a", "Chat", "-chat", ".chat", "chat_x", "chat%3Ax", "a".repeat(49)]) {
      const res = await call("PUT", `/api/aliases/${alias}`, { modelName: QWEN.name });
      expect(res, alias).toMatchObject({
        status: 400,
        json: { error: { code: "validation_failed", details: { fields: ["alias"] } } },
      });
    }
    for (const alias of ["a".repeat(48), "gpt-4o-mini", "gpt-4.1-mini"]) {
      const res = await call("PUT", `/api/aliases/${alias}`, { modelName: QWEN.name });
      expect(res, alias).toMatchObject({ status: 200, json: { alias } });
    }
    expect((await call("DELETE", "/api/aliases/gpt-4.1-mini")).status).toBe(204);
  });

  it("refuses a model's own name and an unknown target", async () => {
    await db().insert(models).values({ name: "untagged", installed: false, updatedAt: now });
    expect(await call("PUT", "/api/aliases/untagged", { modelName: QWEN.name })).toMatchObject({
      status: 409,
      json: { error: { code: "conflict" } },
    });
    expect(await call("PUT", "/api/aliases/chat-default", { modelName: "nope:1b" })).toMatchObject({
      status: 400,
      json: { error: { details: { fields: ["modelName"] } } },
    });
    expect(await db().select().from(modelAliases)).toEqual([]);
  });
});

describe("with the real hub", () => {
  const real = createApp();

  beforeEach(async () => {
    await runInDurableObject(hubStub(env), async (_instance, ctx) => {
      for (const ws of ctx.getWebSockets()) ws.close(1000, "test-reset");
      await ctx.storage.deleteAll();
    });
  });
  afterEach(closeAll);

  it("lists nothing before a connector has ever joined", async () => {
    expect((await call("GET", "/api/models", undefined, real)).json).toEqual({
      online: false,
      items: [],
      nextCursor: null,
    });
  });

  it("shows the connector's inventory and loaded models", async () => {
    const connector = await connect();
    await connector.hello();
    connector.send(frame("node.inventory", { models: [QWEN] }));
    connector.send(frame("node.metrics", { loaded: [{ name: QWEN.name, vramMb: 1800 }] }));
    await eventually(async () => {
      expect((await call("GET", "/api/models", undefined, real)).json).toMatchObject({
        online: true,
        items: [{ name: QWEN.name, exposed: false, loaded: true, vramMb: 1800 }],
      });
    });
  });
});
