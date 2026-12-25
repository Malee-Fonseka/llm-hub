import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { modelAliases, models } from "../src/db/schema.js";
import { MAX_OPEN_OPS } from "../src/hub/config.js";
import { AuditRepository } from "../src/repositories/audit.js";
import { withTag } from "../src/services/model-ops.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db } from "./db-helpers.js";
import { eventually, frame, type TestConnector } from "./node-helpers.js";
import { endV1, nextOf, QWEN, ready, resetV1 } from "./v1-helpers.js";

// The model operations from `/api` through NodeHub to a connector played by the test, and back.

const UNKNOWN = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
const SLASHED = "hf.co/user/model:Q4";
const app = createApp();
let token: string;

beforeEach(async () => {
  await resetV1(); // has qwen3:1.7b behind the alias `chat-default`, and gemma3:1b
  await addAdmin();
  token = await newSession(true);
});
afterEach(endV1);

interface Answer {
  status: number;
  json: {
    opId?: string;
    status?: string;
    items?: { opId: string; kind: string }[];
    error?: { code: string; message?: string; details?: object };
  } & Record<string, unknown>;
}

async function call(method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await app.request(
    `${API_BASE}/api${path}`,
    {
      method,
      headers: apiHeaders(token),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
  return { status: res.status, json: await res.json<Answer["json"]>() };
}
const path = (name: string, action = "") => `/models/${encodeURIComponent(name)}${action}`;
const pull = (name: string) => call("POST", "/models/pull", { name });

const row = async (name: string) =>
  (await db().select().from(models).where(eq(models.name, name)))[0];

const inventory = (connector: TestConnector, ...names: string[]) => {
  const list = names.map((name) => ({ name, sizeBytes: 1, modifiedAt: 1 }));
  connector.send(frame("node.inventory", { models: list }));
};
/** A connected PC with these models (the hub knows them when this returns). */
async function pc(...names: string[]): Promise<TestConnector> {
  const connector = await ready();
  inventory(connector, ...names);
  await eventually(async () => {
    const { items } = (await call("GET", "/models")).json as unknown as {
      items: { name: string; installed: boolean }[];
    };
    const installed = items.filter((m) => m.installed).map((m) => m.name);
    expect(installed).toEqual([...names].sort());
  });
  return connector;
}
const settled = (opId: string) =>
  eventually(async () => {
    const { json } = await call("GET", `/ops/${opId}`);
    expect(json.status).not.toBe("running");
    return json;
  });
const audited = async () =>
  (await new AuditRepository(db()).list(50))
    .filter((r) => r.action.startsWith("model."))
    .map(({ action, targetId, details, ip }) => ({ action, targetId, details, ip }))
    .reverse();

describe("withTag", () => {
  it.each([
    ["qwen3", "qwen3:latest"],
    ["qwen3:1.7b", "qwen3:1.7b"],
    ["hf.co/user/model", "hf.co/user/model:latest"],
    ["hf.co/user/model:Q4", "hf.co/user/model:Q4"],
    ["registry.local:5000/model", "registry.local:5000/model:latest"],
  ])("%s → %s", (name, expected) => {
    expect(withTag(name)).toBe(expected);
  });
});

describe("a download", () => {
  it("can be followed, and the model is in the table once it has succeeded", async () => {
    const connector = await pc(QWEN, "gemma3:1b");
    const { status, json } = await pull("new");
    expect(status).toBe(202);
    const opId = json.opId ?? "";
    expect(await nextOf(connector, "model.pull")).toMatchObject({
      id: opId,
      payload: { name: "new:latest" },
    });
    const progress = { status: "pulling", completed: 5, total: 10 };
    connector.send(frame("op.progress", progress, { id: opId }));
    await eventually(async () => {
      expect((await call("GET", `/ops/${opId}`)).json).toMatchObject({
        opId,
        kind: "pull",
        target: "new:latest",
        status: "running",
        progress,
      });
    });
    expect(await row("new:latest")).toBeUndefined();

    inventory(connector, QWEN, "gemma3:1b", "new:latest");
    connector.send(frame("op.result", { ok: true }, { id: opId }));
    expect(await settled(opId)).toMatchObject({ status: "succeeded" });
    expect(await row("new:latest")).toMatchObject({ installed: true, exposed: false });
    expect(await audited()).toEqual([
      { action: "model.pull", targetId: "new:latest", details: { opId }, ip: "203.0.113.9" },
    ]);
    expect((await call("GET", "/ops")).json).toMatchObject({ items: [{ opId }], nextCursor: null });
  });

  it("can be cancelled", async () => {
    const connector = await pc();
    const opId = (await pull("new:1b")).json.opId ?? "";
    await nextOf(connector, "model.pull");
    expect(await call("POST", `/ops/${opId}/cancel`)).toEqual({ status: 202, json: { opId } });
    expect(await nextOf(connector, "op.cancel")).toMatchObject({ id: opId });
    const result = { ok: false, code: "CANCELLED", message: "cancelled" };
    connector.send(frame("op.result", result, { id: opId }));
    expect(await settled(opId)).toMatchObject({
      status: "failed",
      error: { code: "cancelled", message: "cancelled" },
    });
  });

  it("is refused offline, for a bad name, and when too many are open", async () => {
    expect(await pull("new:1b")).toMatchObject({
      status: 503,
      json: { error: { code: "node_offline" } },
    });
    await pc();
    for (const name of ["bad name", "", "x".repeat(125), undefined]) {
      expect(await call("POST", "/models/pull", { name })).toMatchObject({
        status: 400,
        json: { error: { code: "validation_failed", details: { fields: ["name"] } } },
      });
    }
    for (let i = 0; i < MAX_OPEN_OPS; i++) expect((await pull(`m${String(i)}`)).status).toBe(202);
    expect(await pull("one-more")).toMatchObject({
      status: 503,
      json: { error: { code: "queue_full" } },
    });
    expect(await audited()).toHaveLength(MAX_OPEN_OPS); // refused ones are not audited
  });
});

describe("a delete", () => {
  it("removes the model but keeps its settings", async () => {
    const connector = await pc(QWEN, SLASHED);
    await call("PATCH", path(SLASHED), { exposed: true, contextLength: 2048 });
    const { status, json } = await call("DELETE", path(SLASHED));
    expect(status).toBe(202);
    const opId = json.opId ?? "";
    expect(await nextOf(connector, "model.delete")).toMatchObject({
      id: opId,
      payload: { name: SLASHED },
    });
    inventory(connector, QWEN);
    connector.send(frame("op.result", { ok: true }, { id: opId }));
    await settled(opId);
    expect(await row(SLASHED)).toMatchObject({
      installed: false,
      exposed: true,
      contextLength: 2048,
    });
    expect((await audited()).at(-1)).toMatchObject({ action: "model.delete", targetId: SLASHED });

    // It is gone now: there is nothing left to delete, load or unload.
    for (const [method, target] of [
      ["DELETE", path(SLASHED)],
      ["POST", path(SLASHED, "/load")],
      ["POST", path(SLASHED, "/unload")],
    ] as const) {
      expect(await call(method, target)).toMatchObject({
        status: 409,
        json: { error: { code: "conflict" } },
      });
    }
  });

  it("is refused while an alias points to the model", async () => {
    const connector = await pc(QWEN);
    expect(await call("DELETE", path(QWEN))).toMatchObject({
      status: 409,
      json: { error: { code: "conflict", details: { aliases: ["chat-default"] } } },
    });
    await db().delete(modelAliases).where(eq(modelAliases.modelName, QWEN));
    expect((await call("DELETE", path(QWEN))).status).toBe(202);
    expect((await connector.next()).type).toBe("model.delete"); // the refused one was never sent
  });
});

describe("load and unload", () => {
  it("use what requests use, so the engine does not load the model twice", async () => {
    const connector = await pc(QWEN);
    await call("PATCH", path(QWEN), { contextLength: 8192 });
    const load = await call("POST", path(QWEN, "/load"));
    expect(load.status).toBe(202);
    expect(await nextOf(connector, "model.load")).toMatchObject({
      id: load.json.opId,
      payload: { name: QWEN, keepAlive: "5m", numCtx: 8192 },
    });
    const unload = await call("POST", path(QWEN, "/unload"));
    expect(await nextOf(connector, "model.unload")).toMatchObject({
      id: unload.json.opId,
      payload: { name: QWEN },
    });
    expect((await call("GET", "/ops")).json.items?.map((o) => o.kind)).toEqual(["unload", "load"]);
  });

  it("does not load while paused", async () => {
    await pc(QWEN);
    await call("POST", "/node/pause");
    expect(await call("POST", path(QWEN, "/load"))).toMatchObject({
      status: 503,
      json: { error: { code: "node_paused" } },
    });
    expect((await call("POST", path(QWEN, "/unload"))).status).toBe(202);
  });

  it("know only the models of the table", async () => {
    await pc(QWEN);
    for (const action of ["/load", "/unload"]) {
      expect(await call("POST", path("nope:1b", action))).toMatchObject({
        status: 404,
        json: { error: { code: "not_found" } },
      });
    }
    expect((await call("DELETE", path("nope:1b"))).status).toBe(404);
  });
});

describe("access", () => {
  const routes = [
    ["POST", "/models/pull"],
    ["DELETE", path(QWEN)],
    ["POST", path(QWEN, "/load")],
    ["POST", path(QWEN, "/unload")],
    ["GET", "/ops"],
    ["GET", `/ops/${UNKNOWN}`],
    ["POST", `/ops/${UNKNOWN}/cancel`],
  ] as const;

  const send = async (method: string, target: string, headers: Record<string, string>) => {
    const init = { method, headers, ...(method === "GET" ? {} : { body: '{"name":"new:1b"}' }) };
    return (await app.request(`${API_BASE}/api${target}`, init, env)).status;
  };

  it.each(routes)("%s %s needs the owner's session and origin", async (method, target) => {
    await pc(QWEN);
    expect(await send(method, target, apiHeaders())).toBe(401);
    expect(await send(method, target, apiHeaders(await newSession(false)))).toBe(401);
    if (method !== "GET") {
      const foreign = apiHeaders(token, { Origin: "https://evil.example" });
      expect(await send(method, target, foreign)).toBe(403);
    }
    expect((await call("GET", "/ops")).json.items).toEqual([]);
  });

  it("answers 404 for an unknown operation and 400 for a bad id", async () => {
    for (const [method, action] of [
      ["GET", ""],
      ["POST", "/cancel"],
    ] as const) {
      expect((await call(method, `/ops/${UNKNOWN}${action}`)).status).toBe(404);
      expect((await call(method, `/ops/nope${action}`)).status).toBe(400);
    }
  });
});
