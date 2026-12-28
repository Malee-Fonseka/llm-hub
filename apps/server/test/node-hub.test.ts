import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { HttpHubClient } from "@llm-hub/worker/adapters/http-hub-client";
import { FRAME_MAX_BYTES, type EnqueueBody } from "@llm-hub/protocol";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { openDatabase } from "../src/db/open.js";
import { sqlDatabase } from "../src/db/sqlite-d1.js";
import { SOCKET_MAX_BYTES } from "../src/hub/node-hub.js";
import { SqliteHubStorage } from "../src/hub/storage.js";
import { logged, NODE_TOKEN } from "./log-guard.js";
import { MIGRATIONS, startSite } from "./site.js";

// What is different from the Durable Object. The rest of the hub is tested by the Worker's own tests, which run here,
// too (vitest.shared.config.ts).

const root = mkdtempSync(join(tmpdir(), "llm-hub-node-hub-test-"));
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let count = 0;
const newFile = () => join(root, `${String(++count)}.db`);
function openFile(file = newFile()): DatabaseSync {
  const db = openDatabase({ file, migrations: MIGRATIONS });
  undo.push(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

async function start(db = openFile()) {
  const settings = {
    DB: sqlDatabase(db),
    NODE_TOKEN,
    TOTP_ENC_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    API_KEY_PEPPER: "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=",
  };
  const site = await startSite(db, settings, {
    origin: "https://hub.example.com",
    visit: () => ({ ip: "192.0.2.1", origin: "https://hub.example.com", secure: true }),
  });
  let running = true;
  const stop = async () => {
    if (running) await site.stop();
    running = false;
  };
  undo.push(stop);
  return { ...site, db, stop, client: new HttpHubClient(() => site.hub) };
}
type Site = Awaited<ReturnType<typeof start>>;

interface Frame {
  readonly type: string;
  readonly id: string;
  readonly payload: Record<string, unknown>;
}
const frame = (type: string, payload: object, id?: string) =>
  JSON.stringify({ v: 1, type, ts: Date.now(), payload, ...(id === undefined ? {} : { id }) });
const HELLO = frame("hello", {
  nodeId: "test-pc",
  connectorVersion: "0.1.0",
  engine: { name: "ollama", version: "0.40.22" },
  gpu: { name: "Test GPU", vramTotalMb: 4096 },
});
const inventory = (...names: string[]) =>
  frame("node.inventory", {
    models: names.map((name) => ({ name, sizeBytes: 1, modifiedAt: 1 })),
  });

const headersFor = (more: Record<string, string> = {}) => ({
  Authorization: `Bearer ${NODE_TOKEN}`,
  "X-Protocol-Version": "1",
  ...more,
});

/** A connector over a real WebSocket. */
async function connect({ port }: Pick<Site, "port">, more?: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/node/connect`, {
    headers: headersFor(more),
  });
  const frames: Frame[] = [];
  let pongs = 0;
  ws.on("message", (data: Buffer) => {
    const text = data.toString("utf8");
    if (text === "pong") pongs += 1;
    else frames.push(JSON.parse(text) as Frame);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on("close", (code, reason) => {
      resolve({ code, reason: reason.toString() });
    });
  });
  undo.push(() => {
    ws.terminate();
  });
  await once(ws, "open");
  const next = (type: string) =>
    vi.waitFor(() => {
      const at = frames.findIndex((f) => f.type === type);
      const [found] = at < 0 ? [] : frames.splice(0, at + 1).slice(-1);
      if (found === undefined) throw new Error(`no ${type} yet`);
      return found;
    });
  return { ws, closed, next, pongs: () => pongs };
}
async function online(site: Site) {
  const connector = await connect(site);
  connector.ws.send(HELLO);
  await connector.next("hello.ack");
  return connector;
}
const socketOf = (ws: WebSocket) => (ws as unknown as { readonly _socket: Socket })._socket;

const question = (): EnqueueBody => ({
  requestId: crypto.randomUUID(),
  priority: "api",
  model: "qwen3:1.7b",
  messages: [{ role: "user", content: "PROMPT-TEXT" }],
  options: { maxTokens: 16, numCtx: 4096 },
  keepAlive: "5m",
  output: { format: "events" },
});

describe("a connector", () => {
  it("may send its login and its models in one packet", async () => {
    const site = await start();
    for (let i = 0; i < 10; i++) {
      const { ws, next } = await connect(site);
      const socket = socketOf(ws);
      socket.cork();
      ws.send(HELLO);
      ws.send(inventory(`m:${String(i)}`));
      socket.uncork();
      await next("hello.ack");
      await vi.waitFor(async () => {
        expect((await site.client.state()).inventory?.models[0]?.name).toBe(`m:${String(i)}`);
      });
    }
    expect(logged("hub.frame_rejected")).toEqual([]);
  });

  it("gets an answer to its ping, and is offline when it stops asking", async () => {
    const site = await start();
    const { ws, pongs } = await online(site);
    const from = Date.now();
    const clock = vi.spyOn(Date, "now");
    undo.push(() => {
      clock.mockRestore();
    });
    const onlineAfter = async (ms: number) => {
      clock.mockReturnValue(from + ms);
      return (await site.client.state()).online;
    };
    expect(await onlineAfter(50_000)).toBe(true);
    ws.send("ping");
    await vi.waitFor(() => {
      expect(pongs()).toBe(1);
    });
    expect(await onlineAfter(100_000)).toBe(true);
    expect(await onlineAfter(120_000)).toBe(false);
  });

  it("is told why it cannot come in", async () => {
    const site = await start();
    const { closed } = await connect(site, { "X-Protocol-Version": "99" });
    expect(await closed).toEqual({ code: 4426, reason: "version_unsupported" });

    const refused = httpRequest({
      port: site.port,
      path: "/node/connect",
      headers: {
        ...headersFor(),
        Authorization: "Bearer wrong",
        Connection: "Upgrade",
        Upgrade: "websocket",
      },
    }).end();
    const [answer] = (await once(refused, "response")) as [IncomingMessage];
    const pieces = (await answer.toArray()) as Buffer[];
    expect(answer.statusCode).toBe(401);
    expect(answer.headers).toMatchObject({
      connection: "close",
      "x-content-type-options": "nosniff",
    });
    expect(JSON.parse(Buffer.concat(pieces).toString())).toEqual({
      error: { code: "unauthorized", message: "Invalid node token" },
    });
    expect((await site.client.state()).online).toBe(false);
  });

  it.each(["/v1/models", "/node/connect"])("does not take away %s with HTTP/2", async (path) => {
    const { port } = await start();
    const headers = { Connection: "Upgrade, HTTP2-Settings", Upgrade: "h2c" };
    const request = httpRequest({ port, path, headers }).end();
    const [answer] = (await once(request, "response")) as [IncomingMessage];
    expect(Buffer.concat((await answer.toArray()) as Buffer[]).toString()).toBe("plain http");
  });

  it.each([
    ["too large", FRAME_MAX_BYTES + 1, 4413],
    ["much too large", SOCKET_MAX_BYTES + 1, 1009],
  ])("is closed when a frame is %s", async (_name, bytes, code) => {
    const site = await start();
    const { ws, closed } = await online(site);
    ws.send("x".repeat(bytes));
    expect((await closed).code).toBe(code);
    await vi.waitFor(async () => {
      expect((await site.client.state()).online).toBe(false);
    });
    await online(site);
  });
});

describe("an error while an event is handled", () => {
  it("is logged, and the hub goes on", async () => {
    const site = await start();
    const { ws } = await online(site);
    site.db.exec("ALTER TABLE hub_state RENAME TO away");
    ws.send(inventory("lost:1"));
    await vi.waitFor(() => {
      const [failed] = logged("hub.event_failed");
      expect(failed).toMatchObject({ event: "message" });
      expect(failed?.error).toContain("hub_state");
    });
    await expect(site.client.setPaused(true)).rejects.toThrow("hub_state");
    site.db.exec("ALTER TABLE away RENAME TO hub_state");
    ws.send(inventory("found:1"));
    await vi.waitFor(async () => {
      expect((await site.client.state()).inventory?.models[0]?.name).toBe("found:1");
    });
  });
});

describe("a restart", () => {
  it("keeps a pause and the models, and ends what was running", async () => {
    const file = newFile();
    const before = await start(openFile(file));
    const { ws } = await online(before);
    ws.send(inventory("m:1"));
    const opId = await before.client.startOp({ kind: "pull", name: "m:2" });
    await before.client.setPaused(true);

    // As after a crash: the first hub was never stopped.
    const after = await start(openFile(file));
    expect(await after.client.state()).toMatchObject({
      online: false,
      paused: true,
      inventory: { models: [{ name: "m:1" }] },
    });
    expect(await after.client.op(opId)).toMatchObject({
      status: "failed",
      error: { code: "NODE_DISCONNECTED" },
    });
  });

  it("does not forget the alarm", async () => {
    const db = openFile();
    const first = new SqliteHubStorage(db, () => Promise.reject(new Error("too early")));
    await first.setAlarm(Date.now() + 100);
    first.stop();
    const rang = await new Promise<number>((resolve) => {
      const second = new SqliteHubStorage(db, () => {
        resolve(Date.now());
        second.stop();
        return Promise.resolve();
      });
    });
    expect(rang).toBeGreaterThanOrEqual(Number(await first.get("alarm")) - 5);
  });

  it("rings a failed alarm again, and one that is far away not at once", async () => {
    vi.useFakeTimers();
    undo.push(() => vi.useRealTimers());
    const ring = vi.fn(() => Promise.reject(new Error("disk full")));
    const storage = new SqliteHubStorage(openFile(), ring);
    await storage.setAlarm(Date.now() + 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ring).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(ring).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ring).toHaveBeenCalledTimes(2);

    await storage.setAlarm(Date.now() + 30 * 24 * 60 * 60_000); // above the limit of setTimeout
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ring).toHaveBeenCalledTimes(2);
    storage.stop();
  });
});

describe("the storage", () => {
  it("does what a Durable Object's does", async () => {
    const storage = new SqliteHubStorage(openFile(), () => Promise.resolve());
    await storage.put({ "op:1": { n: 1 }, "op:2": { n: 2 }, opX: 3, "OP:3": 4 });
    expect(await storage.get("op:1")).toEqual({ n: 1 });
    expect(await storage.get("none")).toBeUndefined();
    expect(await storage.get(["op:2", "none"])).toEqual(new Map([["op:2", { n: 2 }]]));
    expect([...(await storage.list({ prefix: "op:" })).keys()]).toEqual(["op:1", "op:2"]);
    expect([...(await storage.list({ prefix: "op:", reverse: true })).keys()]).toEqual([
      "op:2",
      "op:1",
    ]);
    expect([await storage.delete("op:1"), await storage.delete("op:1")]).toEqual([true, false]);
    expect(await storage.delete(["op:2", "opX", "none"])).toBe(2);
  });

  it("stores the entries of one call together or not at all", async () => {
    const storage = new SqliteHubStorage(openFile(), () => Promise.resolve());
    const circle: Record<string, unknown> = {};
    circle.itself = circle;
    await expect(storage.put({ a: 1, b: circle })).rejects.toThrow();
    expect(await storage.get("a")).toBeUndefined();
  });
});

describe("a stop", () => {
  it("ends a running and a waiting answer with an error, and writes all to the database", async () => {
    const site = await start();
    const { ws, closed, next } = await online(site);
    const running = await site.client.enqueue({
      ...question(),
      record: { source: "api", requestedModel: "qwen3:1.7b", at: Date.now() },
    });
    const { id } = await next("inference.request");
    const waiting = await site.client.enqueue(question());
    ws.send(frame("inference.delta", { content: "ANSWER-TEXT" }, id));
    const texts = [running, waiting].map(({ body }) => new Response(body).text());
    await site.stop();
    const all = "SELECT status, error_code FROM request_logs";
    const rows = site.db
      .prepare(all)
      .all()
      .map((row) => ({ ...row }));
    expect(rows).toEqual([{ status: "error", error_code: "node_disconnected" }]);
    for (const text of await Promise.all(texts)) expect(text).toContain("NODE_DISCONNECTED");
    expect(await closed).toEqual({ code: 1001, reason: "server_stopping" });
    site.db.close(); // nothing needs it any more
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(logged("hub.event_failed")).toEqual([]);
  });

  it("does not wait long for a connector that is silent", async () => {
    const site = await start();
    const { ws } = await online(site);
    socketOf(ws).pause();
    const from = performance.now();
    await site.stop();
    expect(performance.now() - from).toBeLessThan(4000);
    expect(logged("node.disconnected")).toMatchObject([{ code: 1006, wasClean: false }]);
  });
});
