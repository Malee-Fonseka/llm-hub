import { hubRejection, hubState, opList, type EnqueueBody, type HubEvent } from "@llm-hub/protocol";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { webCrypto } from "../src/adapters/crypto.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { appService, keyService, type CoreDeps } from "../src/composition.js";
import { requestLogs } from "../src/db/schema.js";
import { MAX_OPEN_OPS } from "../src/hub/config.js";
import { newApiKey } from "./api-key-helpers.js";
import { db } from "./db-helpers.js";
import { closeAll, connect, eventually, frame, type TestConnector } from "./node-helpers.js";
import { ask, endV1, nextOf, QWEN, ready, resetV1, stub } from "./v1-helpers.js";

// Things that reach the hub at the same moment (ARCHITECTURE §3). Which one comes first is not fixed, so
// these tests say what holds in every order. They use only the hub's HTTP interface and its socket:
// they hold for every hub, not only for the Durable Object (task 13.7).

beforeEach(resetV1);
afterEach(endV1);

const hub = (method: string, path: string, body?: unknown) =>
  stub().fetch(`https://hub${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
/** Reads the answer: the hub counts as busy until then. */
const post = async (path: string, body?: unknown) => {
  const res = await hub("POST", path, body);
  const text = await res.text();
  return { status: res.status, json: text === "" ? undefined : (JSON.parse(text) as unknown) };
};
const state = async () => hubState.parse(await (await hub("GET", "/state")).json());

/** How a request ended: the code of its refusal or failure, "done", or "no end" after `/cancel`. */
async function outcome(requestId: string, model = QWEN): Promise<string> {
  const body: EnqueueBody = {
    requestId,
    priority: "api",
    model,
    messages: [{ role: "user", content: "PROMPT-TEXT" }],
    options: { maxTokens: 16, numCtx: 4096 },
    keepAlive: "5m",
    output: { format: "events" },
  };
  const res = await hub("POST", "/enqueue", body);
  const text = await res.text();
  if (!res.ok) return hubRejection.parse(JSON.parse(text)).code;
  const events = text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as HubEvent);
  const ends = events.filter((e) => e.type === "done" || e.type === "error");
  if (ends.length === 0) return "no end";
  expect(ends).toHaveLength(1);
  expect(events.at(-1)).toBe(ends[0]);
  return ends[0]?.type === "error" ? ends[0].code : "done";
}

const finish = (connector: TestConnector, id: string) => {
  const usage = { promptTokens: 1, completionTokens: 1 };
  const payload = { finishReason: "stop", usage, timings: { totalMs: 5 } };
  connector.send(frame("inference.done", payload, { id }));
};
/** The frames the hub has sent and nobody has read: all that come before the answer to a ping. */
async function framesSoFar(connector: TestConnector) {
  const frames: { type: string; id?: string }[] = [];
  const pong = new Promise<void>((resolve) => {
    connector.ws.addEventListener("message", ({ data }) => {
      if (data === "pong") resolve();
    });
  });
  connector.ws.send("ping");
  await pong;
  for (;;) {
    // "pong" is not JSON: it ends the list.
    const next = await connector.next().catch((error: unknown) => {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
    if (next === undefined) return frames;
    frames.push(next);
  }
}

describe("a pause at the same time as", () => {
  // The pause is sent before, between or after three requests.
  const positions = [0, 1, 2, 3];
  it.each([...positions.map((p) => [p, "idle"]), ...positions.map((p) => [p, "busy"])] as const)(
    "three requests (position %i, %s PC)",
    async (position, pc) => {
      const connector = await ready();
      const outcomes: Promise<string>[] = [];
      if (pc === "busy") {
        for (let i = 0; i < 3; i++) outcomes.push(outcome(crypto.randomUUID()));
        await eventually(async () => {
          expect((await state()).queue).toEqual({ inFlight: 1, waiting: 2 });
        });
      }
      let paused: Promise<unknown> | undefined;
      for (let i = 0; i <= 3; i++) {
        if (i === position) paused = post("/pause");
        if (i < 3) outcomes.push(outcome(crypto.randomUUID()));
      }
      await paused;

      const first = await connector.next();
      const ran = first.type === "inference.request";
      if (pc === "busy") expect(ran).toBe(true);
      if (ran) {
        // One was faster than the pause: it may finish, and the unload waits for it.
        await eventually(async () => {
          expect((await state()).queue).toEqual({ inFlight: 1, waiting: 0 });
        });
        finish(connector, (first as unknown as { id: string }).id);
      }
      expect((ran ? await connector.next() : first).type).toBe("model.unload_all");
      const ended = await Promise.all(outcomes);
      expect(ended.filter((o) => o === "done")).toHaveLength(ran ? 1 : 0);
      expect(ended.filter((o) => o !== "done").every((o) => o === "NODE_PAUSED")).toBe(true);
      expect(await framesSoFar(connector)).toEqual([]);
    },
  );

  it.each([true, false])(
    "a load: nothing is loaded after the unload (load first: %s)",
    async (first) => {
      const connector = await ready();
      const load = () => post("/ops", { kind: "load", name: QWEN, keepAlive: "5m", numCtx: 4096 });
      const [loaded] = first
        ? await Promise.all([load(), post("/pause")])
        : (await Promise.all([post("/pause"), load()])).reverse();
      const types = (await framesSoFar(connector)).map((f) => f.type);
      // The connector stops a load that comes before the unload.
      if (loaded?.status === 200) expect(types).toEqual(["model.load", "model.unload_all"]);
      else {
        expect(loaded).toMatchObject({ status: 503, json: { code: "NODE_PAUSED" } });
        expect(types).toEqual(["model.unload_all"]);
      }
    },
  );

  it("an unload of one model: both are answered", async () => {
    const connector = await ready();
    const [{ json }] = await Promise.all([
      post("/ops", { kind: "unload", name: QWEN }),
      post("/pause"),
    ]);
    for (const { type, id } of await framesSoFar(connector)) {
      expect(type).toMatch(/^model\.unload(_all)?$/);
      connector.send(frame("op.result", { ok: true }, { id }));
    }
    await eventually(async () => {
      expect(await state()).toMatchObject({ paused: true, unloadPending: false });
      const { items } = opList.parse(await (await hub("GET", "/ops")).json());
      expect(items).toMatchObject([{ ...(json as object), status: "succeeded" }]);
    });
  });

  it("a resume: the state is one of the two, never a mix", async () => {
    const connector = await ready();
    await Promise.all([post("/pause"), post("/resume")]);
    const { paused, unloadPending } = await state();
    expect(unloadPending).toBe(paused);
    await framesSoFar(connector);
    await post("/resume");
    const next = outcome(crypto.randomUUID());
    finish(connector, (await nextOf(connector, "inference.request")).id);
    expect(await next).toBe("done");
  });
});

it("a request right after a resume runs, and the late answer to the unload changes nothing", async () => {
  const connector = await ready();
  await post("/pause");
  const unload = await nextOf(connector, "model.unload_all");
  await post("/resume");
  const next = outcome(crypto.randomUUID());
  const { id } = await nextOf(connector, "inference.request");
  const failed = { ok: false, code: "OP_FAILED", message: "a model is still in memory" };
  connector.send(frame("op.result", failed, { id: unload.id }));
  finish(connector, id);
  expect(await next).toBe("done");
  expect(await state()).toMatchObject({ paused: false, unloadPending: false });
  expect((await framesSoFar(connector)).map((f) => f.type)).toEqual([]);
});

describe("a new connector", () => {
  it("takes over the waiting requests, not the running one", async () => {
    const old = await ready();
    const [a, b, c] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
    const running = outcome(a);
    await nextOf(old, "inference.request");
    const waiting = [outcome(b), outcome(c)];
    await eventually(async () => {
      expect((await state()).queue).toEqual({ inFlight: 1, waiting: 2 });
    });
    const next = await ready();
    expect(await running).toBe("NODE_DISCONNECTED");
    expect((await old.closed).code).toBe(4000);
    finish(next, a); // unknown on this connection
    const order: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { id } = await nextOf(next, "inference.request");
      order.push(id);
      finish(next, id);
    }
    expect(order.sort()).toEqual([b, c].sort());
    expect(await Promise.all(waiting)).toEqual(["done", "done"]);
  });

  it("wins alone when several come at once", async () => {
    const all = await Promise.all([connect(), connect(), connect()]);
    const codes: number[] = [];
    for (const { closed } of all) void closed.then(({ code }) => codes.push(code));
    await eventually(() => {
      expect(codes).toEqual([4000, 4000]);
      return Promise.resolve();
    });
    const [left] = all.filter(({ ws }) => ws.readyState === WebSocket.READY_STATE_OPEN);
    await left?.hello();
    expect((await state()).online).toBe(true);
  });
});

describe("a PC that runs two requests at once", () => {
  /** Sends `count` requests, one after the other; the first two run. */
  async function busy(count: number, offer = 2) {
    const connector = await ready(offer);
    const ids = Array.from({ length: count }, () => crypto.randomUUID());
    const ended: Promise<string>[] = [];
    for (const [i, id] of ids.entries()) {
      ended.push(outcome(id));
      const queue = { inFlight: Math.min(i + 1, 2), waiting: Math.max(i - 1, 0) };
      await eventually(async () => {
        expect((await state()).queue).toEqual(queue);
      });
    }
    const requests = await framesSoFar(connector);
    expect(requests.map((f) => f.id)).toEqual(ids.slice(0, 2));
    return { connector, ids, ended };
  }
  const at = (ids: string[], i: number) => ids[i] ?? "";

  it("a pause lets both finish, then unloads", async () => {
    const { connector, ids, ended } = await busy(4);
    await post("/pause");
    expect(await Promise.all(ended.slice(2))).toEqual(["NODE_PAUSED", "NODE_PAUSED"]);
    finish(connector, at(ids, 1));
    expect(await ended[1]).toBe("done");
    expect(await framesSoFar(connector)).toEqual([]);
    finish(connector, at(ids, 0));
    expect(await ended[0]).toBe("done");
    expect((await connector.next()).type).toBe("model.unload_all");
  });

  it("a cancel ends one, and the next takes its place", async () => {
    const { connector, ids, ended } = await busy(3);
    await post("/cancel", { requestId: at(ids, 0) });
    expect(await framesSoFar(connector)).toMatchObject([
      { type: "inference.cancel", id: at(ids, 0) },
      { type: "inference.request", id: at(ids, 2) },
    ]);
    for (const i of [1, 2]) finish(connector, at(ids, i));
    expect(await Promise.all(ended)).toEqual(["no end", "done", "done"]);
  });

  it("a lost connection ends both and the waiting one", async () => {
    const { connector, ended } = await busy(3);
    connector.ws.close(1000, "test");
    const lost = "NODE_DISCONNECTED";
    expect(await Promise.all(ended)).toEqual([lost, lost, lost]);
  });

  it("a new connector that offers one gets one at a time", async () => {
    const { ids, ended } = await busy(4);
    const next = await ready();
    expect(await Promise.all(ended.slice(0, 2))).toEqual(Array(2).fill("NODE_DISCONNECTED"));
    for (const i of [2, 3]) {
      const requests = await framesSoFar(next);
      expect(requests.map((f) => f.id)).toEqual([at(ids, i)]);
      finish(next, at(ids, i));
      expect(await ended[i]).toBe("done");
    }
  });

  it("a request for another model waits for both", async () => {
    const { connector, ids, ended } = await busy(2);
    const other = crypto.randomUUID();
    const last = outcome(other, "gemma3:1b");
    finish(connector, at(ids, 0));
    await ended[0];
    expect((await state()).queue).toEqual({ inFlight: 1, waiting: 1 });
    expect(await framesSoFar(connector)).toEqual([]);
    finish(connector, at(ids, 1));
    expect(await connector.next()).toMatchObject({ type: "inference.request", id: other });
    finish(connector, other);
    expect(await last).toBe("done");
  });
});

it.each([true, false])(
  "a client that leaves with the last token ends its request once (cancel first: %s)",
  async (cancelFirst) => {
    const connector = await ready();
    const { key } = await newApiKey();
    const answer = ask(key);
    const { id } = await nextOf(connector, "inference.request");
    connector.send(frame("inference.delta", { content: "x" }, { id }));
    const cancel = () => post("/cancel", { requestId: id });
    if (cancelFirst) {
      const cancelled = cancel();
      finish(connector, id);
      await cancelled;
    } else {
      finish(connector, id);
      await cancel();
    }
    const { status } = await answer;
    expect([200, 499]).toContain(status);
    const next = outcome(crypto.randomUUID());
    finish(connector, (await nextOf(connector, "inference.request")).id);
    expect(await next).toBe("done");
    // The log says the same as the answer.
    await eventually(async () => {
      expect(await db().select().from(requestLogs)).toMatchObject([{ id, httpStatus: status }]);
    });
  },
);

describe("a key that is taken back while its request waits", () => {
  it.each(["revoked", "deleted"])(
    "%s: the request still ends, later ones are refused",
    async (how) => {
      const connector = await ready();
      const [first, second] = [await newApiKey(), await newApiKey()];
      const running = ask(first.key);
      const { id } = await nextOf(connector, "inference.request");
      const waiting = ask(second.key);
      await eventually(async () => {
        expect((await state()).queue).toEqual({ inFlight: 1, waiting: 1 });
      });
      const deps: CoreDeps = { ids: uuidV7IdGen, clock: { now: Date.now }, crypto: webCrypto };
      await keyService(env, deps).revoke(second.id, "203.0.113.9");
      if (how === "deleted") await appService(env, deps).delete(second.appId, "203.0.113.9");
      finish(connector, id);
      finish(connector, (await nextOf(connector, "inference.request")).id);
      expect([(await running).status, (await waiting).status]).toEqual([200, 200]);
      expect((await ask(second.key)).status).toBe(401);
      await eventually(async () => {
        expect(await db().select().from(requestLogs)).toHaveLength(2);
      });
    },
  );
});

describe("model operations at once", () => {
  const start = (name: string, kind = "pull") => post("/ops", { kind, name });

  it("the same download starts once", async () => {
    const connector = await ready();
    const started = await Promise.all(Array.from({ length: 5 }, () => start("new:1b")));
    expect(new Set(started.map(({ json }) => (json as { opId: string }).opId)).size).toBe(1);
    expect((await framesSoFar(connector)).map((f) => f.type)).toEqual(["model.pull"]);
  });

  it("no more than the limit start", async () => {
    await ready();
    const names = Array.from({ length: MAX_OPEN_OPS + 3 }, (_, i) => `m${String(i)}:1b`);
    const statuses = (await Promise.all(names.map((name) => start(name)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(MAX_OPEN_OPS);
    expect(statuses.filter((s) => s === 503)).toHaveLength(3);
  });

  it("a cancel and the result: the PC's answer counts", async () => {
    const connector = await ready();
    const { opId } = (await start("new:1b")).json as { opId: string };
    connector.send(frame("op.result", { ok: true }, { id: opId }));
    expect((await post(`/ops/${opId}/cancel`)).status).toBe(204);
    // The PC does not know the operation any more and says nothing.
    await eventually(async () => {
      expect(await (await hub("GET", `/ops/${opId}`)).json()).toMatchObject({
        status: "succeeded",
      });
    });
  });

  it("a lost connection: none stays open", async () => {
    await ready();
    const started = Promise.all(["a:1b", "b:1b", "c:1b"].map((name) => start(name)));
    closeAll();
    for (const { status } of await started) expect([200, 503]).toContain(status);
    await eventually(async () => {
      const { items } = opList.parse(await (await hub("GET", "/ops")).json());
      expect(items.every((op) => op.status === "failed")).toBe(true);
    });
  });
});
