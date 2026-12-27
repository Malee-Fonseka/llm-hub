import { hubState, type EnqueueBody, type HubState } from "@llm-hub/protocol";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hubStub } from "../src/adapters/hub.js";
import { bearerToken, secretEquals } from "../src/adapters/token.js";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/env.js";
import { isHttpsOnlyPath, isPlainHttp } from "../src/middleware/https-only.js";
import { closeAll, connect, connectRequest, eventually, frame, HELLO } from "./node-helpers.js";

const stub = () => hubStub(env);

async function state(): Promise<HubState> {
  const res = await stub().fetch("https://hub/state");
  expect(res.status).toBe(200);
  return hubState.parse(await res.json());
}

beforeEach(async () => {
  await runInDurableObject(stub(), async (_instance, ctx) => {
    for (const ws of ctx.getWebSockets()) ws.close(1000, "test-reset");
    await ctx.storage.deleteAll();
    await ctx.storage.deleteAlarm();
  });
});

afterEach(() => {
  closeAll();
});

describe("HTTPS only (D13)", () => {
  const plain = (path: string, host = "llm-hub.test", init?: RequestInit) =>
    exports.default.fetch(new Request(`http://${host}${path}`, init));

  it("refuses plain http on /api, /node with the API error shape", async () => {
    for (const path of ["/api/anything", "/api", "/node/connect"]) {
      const res = await plain(path);
      expect(res.status).toBe(403);
      expect(await res.json()).toStrictEqual({
        error: { code: "https_required", message: "HTTPS is required" },
      });
    }
  });

  it("refuses plain http on /v1 with the OpenAI error shape", async () => {
    const res = await plain("/v1/chat/completions", "llm-hub.test", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toStrictEqual({
      error: {
        message: "HTTPS is required",
        type: "permission_error",
        param: null,
        code: "https_required",
      },
    });
  });

  it("refuses before checking credentials", async () => {
    const res = await exports.default.fetch(connectRequest({}, "http://llm-hub.test/node/connect"));
    expect(res.status).toBe(403);
  });

  it("also refuses https URLs that CF-Visitor marks as http", async () => {
    const res = await exports.default.fetch(
      new Request("https://llm-hub.test/api/x", { headers: { "CF-Visitor": '{"scheme":"http"}' } }),
    );
    expect(res.status).toBe(403);
  });

  it.each(["localhost:8787", "127.0.0.1:8787", "[::1]:8787", "host.docker.internal:8787"])(
    "allows the local host %s",
    async (host) => {
      // Past the HTTPS check, the request stops at the session check (no cookie).
      expect((await plain("/api/nothing", host)).status).toBe(401);
    },
  );

  it("leaves /health and other paths alone", async () => {
    expect((await plain("/health")).status).toBe(200);
    expect((await plain("/apix")).status).not.toBe(403);
    expect((await plain("/")).status).not.toBe(403);
  });

  it("reads the signals defensively", () => {
    const https = new URL("https://x.test/");
    expect(isPlainHttp(new URL("http://x.test/"), undefined)).toBe(true);
    expect(isPlainHttp(https, undefined)).toBe(false);
    expect(isPlainHttp(https, '{"scheme":"https"}')).toBe(false);
    expect(isPlainHttp(https, "not json")).toBe(false);
    expect(isPlainHttp(https, "null")).toBe(false);
    expect(isHttpsOnlyPath("/nodes")).toBe(false);
    expect(isHttpsOnlyPath("/node")).toBe(true);
    expect(isHttpsOnlyPath("/dev/chat")).toBe(false); // removed in task 3.8
  });
});

describe("GET /node/connect", () => {
  it("answers 426 without a WebSocket upgrade", async () => {
    const res = await exports.default.fetch(
      new Request("https://llm-hub.test/node/connect", {
        headers: { Authorization: `Bearer ${env.NODE_TOKEN}` },
      }),
    );
    expect(res.status).toBe(426);
    expect(await res.json()).toMatchObject({ error: { code: "upgrade_required" } });
  });

  it.each([
    ["missing", {}],
    ["wrong", { Authorization: "Bearer not-the-token-not-the-token-not-the-token" }],
    ["another scheme", { Authorization: `Basic ${env.NODE_TOKEN}` }],
  ])("answers 401 for a %s token", async (_label, headers: Record<string, string>) => {
    const request = connectRequest();
    const sent = new Headers(request.headers);
    sent.delete("authorization");
    for (const [name, value] of Object.entries(headers)) sent.set(name, value);
    const res = await exports.default.fetch(new Request(request.url, { headers: sent }));
    expect(res.status).toBe(401);
    expect(await res.json()).toStrictEqual({
      error: { code: "unauthorized", message: "Invalid node token" },
    });
  });

  it("accepts the scheme in any case", async () => {
    const connector = await connect({ Authorization: `bearer ${env.NODE_TOKEN}` });
    expect((await connector.hello()).type).toBe("hello.ack");
  });

  it("does not forward the token to the hub", async () => {
    const forwarded: Headers[] = [];
    const fakeHub = {
      idFromName: () => ({}),
      get: () => ({
        fetch: (_url: string, init: RequestInit) => {
          forwarded.push(new Headers(init.headers));
          return Promise.resolve(new Response(null, { status: 204 }));
        },
      }),
    };
    // Only the methods the route uses; the env check looks for `idFromName`.
    const fakeEnv = { ...env, NODE_HUB: fakeHub } as unknown as Env;
    await createApp().request(connectRequest(), {}, fakeEnv);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.has("authorization")).toBe(false);
    expect(forwarded[0]?.get("x-protocol-version")).toBe("1");
  });

  it("compares tokens by hash and parses the header strictly", async () => {
    expect(await secretEquals("a".repeat(40), "a".repeat(40))).toBe(true);
    expect(await secretEquals("a".repeat(40), "a".repeat(39))).toBe(false);
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("Bearer  abc ")).toBe("abc");
    expect(bearerToken("Bearer a b")).toBeUndefined();
    expect(bearerToken("Bearer")).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
  });
});

describe("NodeHub session", () => {
  it("answers hello with hello.ack and the hub config", async () => {
    const connector = await connect();
    expect(connector.response.status).toBe(101);
    expect(await connector.hello()).toMatchObject({
      type: "hello.ack",
      payload: { config: { metricsIntervalMs: 30_000, maxConcurrency: 1 } },
    });
  });

  it.each([
    [undefined, 1],
    [1, 1],
    [2, 2],
    [8, 8],
    [100, 8],
  ])("a PC that offers %s requests at once gets %i", async (maxConcurrency, allowed) => {
    const connector = await connect();
    const offer = maxConcurrency === undefined ? {} : { maxConcurrency };
    expect(await connector.hello({ ...HELLO, ...offer })).toMatchObject({
      payload: { config: { maxConcurrency: allowed } },
    });
    expect((await state()).nodeInfo).toMatchObject({ maxConcurrency: allowed });
  });

  it("still knows that number after the hub was evicted", async () => {
    const connector = await connect();
    await connector.hello({ ...HELLO, maxConcurrency: 2 });
    await evictDurableObject(stub());
    const ask = async () => {
      const body: EnqueueBody = {
        requestId: crypto.randomUUID(),
        priority: "api",
        model: "qwen3:1.7b",
        messages: [{ role: "user", content: "PROMPT-TEXT" }],
        options: { maxTokens: 1, numCtx: 4096 },
        keepAlive: "5m",
        output: { format: "events" },
      };
      return stub().fetch("https://hub/enqueue", { method: "POST", body: JSON.stringify(body) });
    };
    const answers = [await ask(), await ask(), await ask()];
    expect((await state()).queue).toEqual({ inFlight: 2, waiting: 1 });
    connector.ws.close(1000, "bye");
    for (const answer of answers) expect(await answer.text()).toContain("NODE_DISCONNECTED");
  });

  it("closes with 4426 for an unsupported protocol version", async () => {
    const connector = await connect({ "X-Protocol-Version": "2" });
    expect(await connector.closed).toMatchObject({ code: 4426 });
  });

  it("replaces the previous connector with 4000", async () => {
    const first = await connect();
    await first.hello();
    const second = await connect();
    expect(await first.closed).toMatchObject({ code: 4000, reason: "replaced" });
    expect((await second.hello()).type).toBe("hello.ack");
    expect((await state()).online).toBe(true);
  });

  it("closes with 4408 when hello does not arrive in time", async () => {
    const connector = await connect();
    const alarmSet = await runInDurableObject(stub(), (_i, ctx) => ctx.storage.getAlarm());
    expect(alarmSet).not.toBeNull();
    await runInDurableObject(stub(), (_i, ctx) =>
      ctx.storage.put("deadlines", { hello: Date.now() - 1 }),
    );
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await connector.closed).toMatchObject({ code: 4408 });
  });

  it("keeps a later deadline when the login timeout is due", async () => {
    const connector = await connect();
    const later = Date.now() + 3_600_000;
    await runInDurableObject(stub(), (_i, ctx) =>
      ctx.storage.put("deadlines", { hello: Date.now() - 1, opCleanup: later }),
    );
    await runDurableObjectAlarm(stub());
    expect(await connector.closed).toMatchObject({ code: 4408 });
    expect(await runInDurableObject(stub(), (_i, ctx) => ctx.storage.getAlarm())).toBe(later);
  });

  it("clears the hello deadline once hello arrives", async () => {
    const connector = await connect();
    await connector.hello();
    const alarm = await runInDurableObject(stub(), (_i, ctx) => ctx.storage.getAlarm());
    expect(alarm).toBeNull();
  });

  it.each([
    ["not JSON", "{oops"],
    ["a bad payload", frame("hello", { nodeId: "" })],
    ["a frame before hello", frame("node.metrics", { loaded: [] })],
  ])("closes with 4400 for %s", async (_label, value) => {
    const connector = await connect();
    connector.send(value);
    expect(await connector.closed).toMatchObject({ code: 4400 });
  });

  it("closes with 4400 for a second hello", async () => {
    const connector = await connect();
    await connector.hello();
    connector.send(frame("hello", HELLO));
    expect(await connector.closed).toMatchObject({ code: 4400 });
  });

  it("closes with 4400 for a binary frame", async () => {
    const connector = await connect();
    connector.ws.send(new Uint8Array([1, 2, 3]));
    expect(await connector.closed).toMatchObject({ code: 4400 });
  });

  it("closes with 4413 for a frame over 1 MiB", async () => {
    const connector = await connect();
    await connector.hello();
    connector.send("x".repeat(1024 * 1024 + 1));
    expect(await connector.closed).toMatchObject({ code: 4413 });
  });

  it("ignores an unknown frame type", async () => {
    const connector = await connect();
    connector.send(frame("future.thing", { anything: true }));
    expect((await connector.hello()).type).toBe("hello.ack");
  });
});

describe("NodeHub state", () => {
  it("is offline and empty before any connector", async () => {
    expect(await state()).toStrictEqual({
      online: false,
      paused: false,
      nodeInfo: null,
      metrics: null,
      inventory: null,
      queue: { inFlight: 0, waiting: 0 },
      unloadPending: false,
    });
  });

  it("is offline while connected but before hello", async () => {
    await connect();
    expect((await state()).online).toBe(false);
  });

  it("stores hello, inventory and metrics, and keeps them after a disconnect", async () => {
    const before = Date.now();
    const connector = await connect();
    await connector.hello();
    const inventory = {
      models: [
        { name: "qwen3:1.7b", sizeBytes: 1_359_293_444, modifiedAt: 1, contextLength: 40_960 },
      ],
    };
    const metrics = { gpu: { utilPct: 3, vramTotalMb: 4096 }, loaded: [] };
    connector.send(frame("node.inventory", inventory));
    connector.send(frame("node.metrics", metrics));

    const live = await eventually(async () => {
      const s = await state();
      expect(s.metrics).not.toBeNull();
      expect(s.inventory).not.toBeNull();
      return s;
    });
    expect(live.online).toBe(true);
    expect(live.nodeInfo).toStrictEqual({
      ...HELLO,
      protocolVersion: 1,
      maxConcurrency: 1, // it offered nothing
      connectedAt: live.nodeInfo?.connectedAt,
    });
    expect(live.nodeInfo?.connectedAt).toBeGreaterThanOrEqual(before);
    expect(live.inventory).toStrictEqual(inventory);
    expect(live.metrics).toMatchObject(metrics);
    expect(live.metrics?.receivedAt).toBeGreaterThanOrEqual(before);

    connector.ws.close(1000, "bye");
    const after = await eventually(async () => {
      const s = await state();
      expect(s.online).toBe(false);
      return s;
    });
    expect(after.nodeInfo).toStrictEqual(live.nodeInfo);
    expect(after.inventory).toStrictEqual(inventory);
  });

  it("ends a connection when the node token has changed, or its token is not known", async () => {
    interface Stored {
      tokenHash?: string;
    }
    const wakeWith = async (change: (stored: Stored) => Stored) => {
      // What a client says about its token does not count.
      const connector = await connect({ "X-Node-Token-Hash": "FALSE" });
      await connector.hello();
      await runInDurableObject(stub(), (_i, ctx) => {
        const [ws] = ctx.getWebSockets().filter((w) => w.readyState === WebSocket.OPEN);
        const stored = ws?.deserializeAttachment() as Stored;
        expect(stored.tokenHash).toMatch(/^[\w-]{43}$/);
        ws?.serializeAttachment(change(stored));
      });
      await evictDurableObject(stub());
      const { online } = await state();
      return { online, closed: online ? undefined : (await connector.closed).code };
    };
    expect(await wakeWith((stored) => stored)).toEqual({ online: true, closed: undefined });
    const other = await wakeWith((stored) => ({ ...stored, tokenHash: "x".repeat(43) }));
    expect(other).toEqual({ online: false, closed: 4401 });
    // Accepted by an older version of the hub: it may connect again.
    const unknown = await wakeWith((stored) => {
      const older = { ...stored };
      delete older.tokenHash;
      return older;
    });
    expect(unknown).toEqual({ online: false, closed: 1000 });
  });

  it("schedules and saves nothing for a report", async () => {
    const connector = await connect();
    await connector.hello();
    connector.send(frame("node.metrics", { gpu: { utilPct: 80 }, loaded: [] }));
    await eventually(async () => {
      expect((await state()).metrics?.gpu?.utilPct).toBe(80);
    });
    await runInDurableObject(stub(), async (_i, ctx) => {
      expect(await ctx.storage.getAlarm()).toBeNull();
    });
  });

  it("drops a deadline of another version, and still serves the others", async () => {
    const connector = await connect(); // never says hello
    await runInDurableObject(stub(), async (_i, ctx) => {
      const past = Date.now() - 1;
      await ctx.storage.put("deadlines", { unknown: past - 1, hello: past });
    });
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await connector.closed).toMatchObject({ code: 4408 });
    await runInDurableObject(stub(), async (_i, ctx) => {
      expect(await ctx.storage.get("deadlines")).toEqual({});
      expect(await ctx.storage.getAlarm()).toBeNull();
    });
  });

  it("answers 404 for unknown internal paths", async () => {
    const res = await stub().fetch("https://hub/nope");
    expect(res.status).toBe(404);
  });
});

describe("NODE_TOKEN in the env schema", () => {
  it.each([
    ["missing", undefined],
    ["too short", "short-secret-value"],
  ])("rejects a %s token without echoing it", (_label, token) => {
    const candidate: Record<string, unknown> = { ...env, NODE_TOKEN: token };
    if (token === undefined) Reflect.deleteProperty(candidate, "NODE_TOKEN");
    let message = "";
    try {
      parseEnv(candidate);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("NODE_TOKEN");
    if (token !== undefined) expect(message).not.toContain(token);
  });
});
