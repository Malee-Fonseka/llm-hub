import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { opList, opRecord, type OpRecord } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HUB_ORIGIN } from "../src/adapters/hub.js";
import { MAX_OPEN_OPS, OP_KEEP_MS } from "../src/hub/config.js";
import { closeAll, eventually, frame, type TestConnector } from "./node-helpers.js";
import { endV1, nextOf, QWEN, ready, resetV1, stub } from "./v1-helpers.js";

// The owner's model operations in NodeHub (PROTO §9), with a connector played by the test.

beforeEach(resetV1);
afterEach(endV1);

const UNKNOWN = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
const GONE = { code: "NODE_DISCONNECTED", message: "The connection to the PC was lost" };

/** Reads the whole answer: the hub counts as busy until then, and could not be evicted. */
async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const response = await stub().fetch(`${HUB_ORIGIN}${path}`, {
    method,
    ...(body === undefined ? {} : { body: text }),
  });
  const answer = await response.text();
  return new Response(answer === "" ? null : answer, { status: response.status });
}

async function start(kind: string, name = QWEN, extra: object = {}): Promise<string> {
  const response = await call("POST", "/ops", { kind, name, ...extra });
  expect(response.status).toBe(200);
  return (await response.json<{ opId: string }>()).opId;
}
/** The status and code of a refused start. */
async function refusal(body: unknown) {
  const response = await call("POST", "/ops", body);
  const { code } = await response.json<{ code: string }>();
  return { status: response.status, code };
}
const get = async (id: string): Promise<OpRecord> =>
  opRecord.parse(await (await call("GET", `/ops/${id}`)).json());
const list = async () => opList.parse(await (await call("GET", "/ops")).json()).items;
const cancel = async (id: string) => (await call("POST", `/ops/${id}/cancel`)).status;

const progress = (connector: TestConnector, id: string, completed: number) => {
  connector.send(frame("op.progress", { status: "pulling", completed, total: 100 }, { id }));
};
const result = (connector: TestConnector, id: string, payload: object = { ok: true }) => {
  connector.send(frame("op.result", payload, { id }));
};
const settled = (id: string) =>
  eventually(async () => {
    const op = await get(id);
    expect(op.status).not.toBe("running");
    return op;
  });

describe("model operations", () => {
  it("go to the PC and can be followed to their end", async () => {
    const connector = await ready();
    const id = await start("pull", "new:1b");
    expect(await nextOf(connector, "model.pull")).toMatchObject({
      id,
      payload: { name: "new:1b" },
    });
    const op = await get(id);
    expect(op).toEqual({
      opId: id,
      kind: "pull",
      target: "new:1b",
      status: "running",
      startedAt: op.startedAt,
    });

    progress(connector, id, 10);
    progress(connector, id, 40);
    await eventually(async () => {
      expect((await get(id)).progress).toEqual({ status: "pulling", completed: 40, total: 100 });
    });
    result(connector, id);
    const done = await settled(id);
    expect(done).toMatchObject({ status: "succeeded", kind: "pull" });
    expect(done.finishedAt).toBeGreaterThanOrEqual(done.startedAt);
    expect(done).not.toHaveProperty("progress");
  });

  it("pass on a load's context length, and what an unload and a delete are about", async () => {
    const connector = await ready();
    const load = await start("load", QWEN, { keepAlive: "5m", numCtx: 8192 });
    expect(await nextOf(connector, "model.load")).toMatchObject({
      id: load,
      payload: { name: QWEN, keepAlive: "5m", numCtx: 8192 },
    });
    const unload = await start("unload");
    expect(await connector.next()).toMatchObject({
      type: "model.unload",
      id: unload,
      payload: { name: QWEN },
    });
    const remove = await start("delete");
    expect(await connector.next()).toMatchObject({
      type: "model.delete",
      id: remove,
      payload: { name: QWEN },
    });
    expect((await list()).map((op) => op.opId)).toEqual([remove, unload, load]); // newest first
  });

  it("keep the PC's reason when they fail", async () => {
    const connector = await ready();
    const id = await start("delete");
    result(connector, id, { ok: false, code: "MODEL_NOT_FOUND", message: "no such model" });
    expect(await settled(id)).toMatchObject({
      status: "failed",
      error: { code: "MODEL_NOT_FOUND", message: "no such model" },
    });
    result(connector, id); // a second answer does not count
    progress(connector, id, 5);
    const other = await start("unload");
    result(connector, other);
    await settled(other);
    expect(await get(id)).toMatchObject({ status: "failed" });
  });

  it("are refused while the PC is offline, or for a bad body", async () => {
    expect(await refusal({ kind: "pull", name: QWEN })).toEqual({
      status: 503,
      code: "NODE_OFFLINE",
    });
    expect(await list()).toEqual([]);
    await ready();
    const bad = { status: 400, code: "PROTOCOL_ERROR" };
    expect(await refusal({ kind: "pull", name: "bad name!" })).toEqual(bad);
    expect(await refusal({ kind: "load", name: QWEN })).toEqual(bad);
    expect(await refusal({ kind: "unload_all", name: QWEN })).toEqual(bad);
    expect(await refusal("{")).toEqual(bad);
  });

  it("do not load a model while paused, but download one", async () => {
    const connector = await ready();
    await call("POST", "/pause");
    const { id: pause } = await nextOf(connector, "model.unload_all");
    expect(await refusal({ kind: "load", name: QWEN, keepAlive: "5m", numCtx: 4096 })).toEqual({
      status: 503,
      code: "NODE_PAUSED",
    });
    const pull = await start("pull");
    await nextOf(connector, "model.pull");
    // The pause and the operation each get their own answer.
    result(connector, pause);
    result(connector, pull);
    expect(await settled(pull)).toMatchObject({ status: "succeeded" });
    expect(await (await call("GET", "/state")).json()).toMatchObject({ unloadPending: false });
    expect(await list()).toHaveLength(1); // the pause is not in the list
  });

  it("start once when asked twice, unless something else came between", async () => {
    const connector = await ready();
    const first = await start("pull");
    expect(await start("pull")).toBe(first);
    const remove = await start("delete");
    const again = await start("pull");
    expect(again).not.toBe(first);
    expect(await list()).toHaveLength(3);
    for (const id of [first, remove, again]) result(connector, id);
    await settled(again);
    expect(await start("pull")).not.toBe(again); // ended: a new one
  });

  it("are limited to ten open ones", async () => {
    const connector = await ready();
    const ids: string[] = [];
    for (let i = 0; i < MAX_OPEN_OPS; i++) ids.push(await start("pull", `m${String(i)}:1b`));
    const extra = { kind: "pull", name: "one-more:1b" };
    expect(await refusal(extra)).toEqual({ status: 503, code: "QUEUE_FULL" });
    expect(await start("pull", "m0:1b")).toBe(ids[0]);
    result(connector, ids[0] ?? "");
    await settled(ids[0] ?? "");
    await start("pull", extra.name);
  });

  it("are cancelled by the PC, not by the hub alone", async () => {
    const connector = await ready();
    const id = await start("pull");
    await nextOf(connector, "model.pull");
    expect(await cancel(id)).toBe(204);
    expect(await connector.next()).toMatchObject({ type: "op.cancel", id });
    expect(await get(id)).toMatchObject({ status: "running" });
    result(connector, id, { ok: false, code: "CANCELLED", message: "cancelled" });
    expect(await settled(id)).toMatchObject({ status: "failed", error: { code: "CANCELLED" } });

    expect(await cancel(id)).toBe(204); // ended: nothing is sent
    await expect(connector.next(100)).rejects.toThrow("no frame");
  });

  it("are not found under an unknown id or another method", async () => {
    expect((await call("GET", `/ops/${UNKNOWN}`)).status).toBe(404);
    expect(await cancel(UNKNOWN)).toBe(404);
    expect((await call("GET", `/ops/${UNKNOWN}/cancel`)).status).toBe(404);
    expect((await call("GET", "/ops/a/b/c")).status).toBe(404);
    expect((await call("DELETE", "/ops")).status).toBe(404);
  });
});

describe("model operations and the connection", () => {
  const stored = (id: string) =>
    runInDurableObject(stub(), (_i, ctx) =>
      ctx.storage.get<OpRecord & { connectionId: string }>(`op:${id}`),
    );

  it("fail when the PC disconnects", async () => {
    await ready();
    const id = await start("pull");
    closeAll();
    // In storage, so it does not depend on somebody asking.
    await eventually(async () => {
      expect(await stored(id)).toMatchObject({ status: "failed", error: GONE });
    });
  });

  it("fail when another connection takes over, and a late answer does not count", async () => {
    const first = await ready();
    const id = await start("pull");
    const second = await ready();
    expect(await stored(id)).toMatchObject({ status: "failed", error: GONE });
    result(second, id);
    const next = await start("unload");
    result(second, next);
    expect(await settled(next)).toMatchObject({ status: "succeeded" });
    expect(await get(id)).toMatchObject({ status: "failed" });
    await first.closed;
  });

  it("fail when the close never arrived: on the next hello, and for whoever asks", async () => {
    await ready();
    const [asked, left] = [await start("pull", "a:1b"), await start("pull", "b:1b")];
    const orphan = (id: string) =>
      runInDurableObject(stub(), async (_i, ctx) => {
        const op = await ctx.storage.get<object>(`op:${id}`);
        await ctx.storage.put(`op:${id}`, { ...op, connectionId: "lost" });
      });
    await orphan(asked);
    expect(await get(asked)).toMatchObject({ status: "failed", error: GONE });
    await orphan(left);
    await ready();
    expect(await stored(left)).toMatchObject({ status: "failed", error: GONE });
  });

  it("go on after the hub was evicted", async () => {
    const connector = await ready();
    const id = await start("pull");
    progress(connector, id, 10);
    await eventually(async () => {
      expect(await get(id)).toHaveProperty("progress");
    });
    await evictDurableObject(stub());
    expect(await get(id)).toMatchObject({ status: "running" });
    expect(await get(id)).not.toHaveProperty("progress");
    progress(connector, id, 60);
    await eventually(async () => {
      expect((await get(id)).progress?.completed).toBe(60);
    });
    result(connector, id);
    expect(await settled(id)).toMatchObject({ status: "succeeded" });
  });

  it("write only their start and end to storage", async () => {
    const connector = await ready();
    const id = await start("pull");
    const before = await stored(id);
    for (let i = 1; i <= 50; i++) progress(connector, id, i);
    await eventually(async () => {
      expect((await get(id)).progress?.completed).toBe(50);
    });
    expect(await stored(id)).toEqual(before);
  });
});

describe("old model operations", () => {
  it("are deleted after 24 hours, the others are not", async () => {
    const connector = await ready();
    const ids = [await start("pull", "old:1b"), await start("pull", "new:1b")] as const;
    const running = await start("pull", "running:1b");
    for (const id of ids) result(connector, id);
    const { finishedAt = 0 } = await settled(ids[0]);
    await settled(ids[1]);
    const deadline = () =>
      runInDurableObject(
        stub(),
        async (_i, ctx) =>
          (await ctx.storage.get<{ opCleanup?: number }>("deadlines"))?.opCleanup ?? null,
      );
    expect(await deadline()).toBe(finishedAt + OP_KEEP_MS);

    // The first ended more than a day ago, and the alarm is due.
    await runInDurableObject(stub(), async (_i, ctx) => {
      const op = await ctx.storage.get<object>(`op:${ids[0]}`);
      await ctx.storage.put(`op:${ids[0]}`, { ...op, finishedAt: Date.now() - OP_KEEP_MS });
      const deadlines = await ctx.storage.get<object>("deadlines");
      await ctx.storage.put("deadlines", { ...deadlines, opCleanup: 1 });
    });
    await runDurableObjectAlarm(stub());
    const left = await list();
    expect(left.map((op) => op.opId)).toEqual([running, ids[1]]);
    expect(await deadline()).toBe((left[1]?.finishedAt ?? 0) + OP_KEEP_MS);
  });
});
