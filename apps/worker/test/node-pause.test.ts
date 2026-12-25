import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { HubState } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { requestLogs } from "../src/db/schema.js";
import { AuditRepository } from "../src/repositories/audit.js";
import { nodeView, type NodeView } from "../src/services/node.js";
import { newApiKey } from "./api-key-helpers.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db } from "./db-helpers.js";
import { closeAll, eventually, frame, type TestConnector } from "./node-helpers.js";
import { ask, endV1, errorOf, nextOf, play, ready, resetV1, stub } from "./v1-helpers.js";

// The pause switch from `/api/node` through NodeHub to a connector played by the test.

const app = createApp();
let token: string;

beforeEach(async () => {
  await resetV1();
  await addAdmin();
  token = await newSession(true);
});
afterEach(endV1);

async function call(method: string, path = "", session = token) {
  const res = await app.request(
    `${API_BASE}/api/node${path}`,
    { method, headers: apiHeaders(session) },
    env,
  );
  return { status: res.status, json: await res.json<NodeView>() };
}
const status = async () => (await call("GET")).json;
const pause = async () => (await call("POST", "/pause")).json;
const resume = async () => (await call("POST", "/resume")).json;

/** What NodeHub stores about the unload it owes: undefined, `{}` (not sent yet) or `{ opId }`. */
const owed = () =>
  runInDurableObject(stub(), (_i, ctx) => ctx.storage.get<{ opId?: string }>("unload"));

const answer = (connector: TestConnector, id: string, payload: object = { ok: true }) => {
  connector.send(frame("op.result", payload, { id }));
};
const pauseEvents = async () =>
  (await new AuditRepository(db()).list(50))
    .filter((r) => /^node\.(pause|resume)$/.test(r.action))
    .map((r) => r.action)
    .reverse();

describe("pause", () => {
  it("unloads the models, refuses requests until resume, then serves again", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    expect(await pause()).toMatchObject({ online: true, paused: true, unloadPending: true });
    const { id } = await nextOf(connector, "model.unload_all");
    expect(await errorOf(await ask(key))).toMatchObject({ status: 503, code: "node_paused" });

    answer(connector, id);
    await eventually(async () => {
      expect(await status()).toMatchObject({ paused: true, unloadPending: false });
    });
    expect(await resume()).toMatchObject({ paused: false, unloadPending: false });
    const served = ask(key);
    await play(connector, { content: "Hi" });
    expect((await served).status).toBe(200);
    expect(await owed()).toBeUndefined(); // the end of a request does not unload anything now
  });

  it("lets the running request finish, fails the waiting one, and only then unloads", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const running = ask(key);
    const { id } = await nextOf(connector, "inference.request");
    const waiting = ask(key);
    await eventually(async () => {
      expect((await status()).queue).toEqual({ inFlight: 1, waiting: 1 });
    });

    expect(await pause()).toMatchObject({ queue: { inFlight: 1, waiting: 0 } });
    expect(await errorOf(await waiting)).toMatchObject({ status: 503, code: "node_paused" });
    expect(await owed()).toEqual({});

    connector.send(frame("inference.delta", { content: "done" }, { id }));
    const usage = { promptTokens: 1, completionTokens: 1 };
    const payload = { finishReason: "stop", usage, timings: { totalMs: 5 } };
    connector.send(frame("inference.done", payload, { id }));
    expect((await running).status).toBe(200);
    // The next frame is the unload: the waiting request was never sent.
    expect((await connector.next()).type).toBe("model.unload_all");
    await eventually(async () => {
      const rows = await db().select().from(requestLogs);
      expect(rows.map((r) => r.errorCode).sort()).toEqual(["node_paused", null]);
    });
  });

  it("sends the unload when the PC connects, if it was offline", async () => {
    expect(await pause()).toMatchObject({ online: false, paused: true, unloadPending: true });
    expect(await owed()).toEqual({});
    const connector = await ready();
    await nextOf(connector, "model.unload_all");
  });

  it("asks again after a lost connection, but not once the unload is confirmed", async () => {
    const first = await ready();
    await pause();
    const lost = await nextOf(first, "model.unload_all");
    const second = await ready(); // replaces the first before it answered
    const { id } = await nextOf(second, "model.unload_all");
    expect(id).not.toBe(lost.id);
    answer(second, lost.id); // a late answer does not count
    await second.next(50).catch(() => undefined);
    expect(await owed()).toEqual({ opId: id });
    answer(second, id);
    await eventually(async () => {
      expect(await owed()).toBeUndefined();
    });

    const third = await ready();
    const { key } = await newApiKey();
    expect((await ask(key)).status).toBe(503); // still paused
    await resume();
    const served = ask(key);
    // The first frame after the login is this request, not another unload.
    expect((await third.next()).type).toBe("inference.request");
    closeAll();
    await served;
  });

  it("keeps owing a failed unload, and pausing again repeats it", async () => {
    const connector = await ready();
    await pause();
    const { id } = await nextOf(connector, "model.unload_all");
    answer(connector, id, { ok: false, code: "OP_FAILED", message: "still in memory" });
    expect(await pause()).toMatchObject({ unloadPending: true });
    const again = await nextOf(connector, "model.unload_all");
    expect(again.id).not.toBe(id);
    expect(await pauseEvents()).toEqual(["node.pause"]);
  });

  it("drops an unload that was not sent yet when resumed", async () => {
    const connector = await ready();
    const { key } = await newApiKey();
    const running = ask(key);
    const { id } = await nextOf(connector, "inference.request");
    await pause();
    await resume();
    const payload = { code: "ENGINE_ERROR", message: "x", retryable: false };
    connector.send(frame("inference.error", payload, { id }));
    await running;
    const next = ask(key);
    expect((await connector.next()).type).toBe("inference.request");
    closeAll();
    await next;
  });

  it("survives an eviction of the hub", async () => {
    await pause();
    await evictDurableObject(stub());
    expect(await status()).toMatchObject({ paused: true, unloadPending: true });
  });

  it("is audited only when it changes something", async () => {
    await resume();
    await pause();
    await pause();
    await resume();
    await resume();
    expect(await pauseEvents()).toEqual(["node.pause", "node.resume"]);
    const [row] = (await new AuditRepository(db()).list(50)).filter((r) => r.action.endsWith("e"));
    expect(row).toMatchObject({ ip: "203.0.113.9" });
  });

  it("needs a full session", async () => {
    for (const session of ["", await newSession(false)]) {
      expect((await call("GET", "", session)).status).toBe(401);
      expect((await call("POST", "/pause", session)).status).toBe(401);
      expect((await call("POST", "/resume", session)).status).toBe(401);
    }
    expect((await status()).paused).toBe(false);
  });
});

describe("GET /api/node", () => {
  it("shows the PC's details, readings and models while online, and only details after", async () => {
    expect(await status()).toEqual({
      online: false,
      paused: false,
      unloadPending: false,
      connectedAt: null,
      lastSeenAt: null,
      nodeInfo: null,
      metrics: null,
      loadedModels: [],
      queue: { inFlight: 0, waiting: 0 },
    });

    const connector = await ready();
    const gpu = { utilPct: 5, vramUsedMb: 1700, vramTotalMb: 4096, tempC: 50 };
    const loaded = [{ name: "qwen3:1.7b", vramMb: 1628, expiresAt: Date.now() + 1000 }];
    connector.send(frame("node.metrics", { gpu, loaded }));
    const nodeInfo = {
      nodeId: "test-pc",
      connectorVersion: "0.1.0",
      protocolVersion: 1,
      engine: { name: "ollama", version: "0.40.22" },
      gpu: { name: "Test GPU", vramTotalMb: 4096 },
    };
    const online = await eventually(async () => {
      const view = await status();
      expect(view.metrics).not.toBeNull();
      return view;
    });
    expect(online).toMatchObject({
      online: true,
      nodeInfo,
      metrics: { gpu },
      loadedModels: loaded,
    });
    expect(online.lastSeenAt).toBe(online.metrics?.receivedAt);
    expect(online.connectedAt).toBeLessThanOrEqual(online.lastSeenAt ?? 0);

    closeAll();
    await eventually(async () => {
      const offline = { online: false, connectedAt: null, metrics: null, loadedModels: [] };
      expect(await status()).toMatchObject({ ...offline, nodeInfo, lastSeenAt: online.lastSeenAt });
    });
  });

  it("leaves out readings from before the current connection", () => {
    const state: HubState = {
      online: true,
      paused: false,
      unloadPending: false,
      nodeInfo: {
        nodeId: "pc",
        connectorVersion: "1",
        protocolVersion: 1,
        engine: { name: "ollama", version: "1" },
        connectedAt: 1000,
      },
      metrics: { loaded: [{ name: "qwen3:1.7b", vramMb: 1 }], receivedAt: 999 },
      inventory: null,
      queue: { inFlight: 0, waiting: 0 },
    };
    expect(nodeView(state)).toMatchObject({ metrics: null, loadedModels: [], lastSeenAt: 1000 });
    const current = { ...state, metrics: { loaded: [], receivedAt: 1000 } };
    expect(nodeView(current).metrics).toEqual({ receivedAt: 1000, gpu: null });
  });
});
