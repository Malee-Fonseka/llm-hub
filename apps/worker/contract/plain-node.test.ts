import { PROTOCOL_VERSION, type EnqueueBody } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { systemClock } from "../src/adapters/clock.js";
import { webCrypto } from "../src/adapters/crypto.js";
import { HttpHubClient } from "../src/adapters/http-hub-client.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { TOKEN_HASH_HEADER, tokenHash } from "../src/adapters/token.js";
import { buildApp } from "../src/build-app.js";
import { dbFor, type SqlDatabase } from "../src/db/client.js";
import { Hub } from "../src/hub/hub.js";
import { SOCKET_OPEN, type HubPlatform, type HubSocket } from "../src/hub/platform.js";
import type { ConnectorUpgrade } from "../src/routes/node.js";

// Task 13.2: the app and the hub without Cloudflare. These tests run in Node, on the smallest platform that
// does the job: everything in memory, and a database that is always empty.

const NODE_TOKEN = "node-token-0123456789abcdef-0123456789";

class MemorySocket implements HubSocket {
  readyState: number = SOCKET_OPEN;
  readonly sent: { type: string; id?: string; payload: Record<string, unknown> }[] = [];
  closedWith: number | undefined;
  private attachment: unknown = null;
  send(text: string) {
    this.sent.push(JSON.parse(text) as (typeof this.sent)[number]);
  }
  close(code: number) {
    this.readyState = 3;
    this.closedWith = code;
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
}

class MemoryStorage {
  readonly values = new Map<string, unknown>();
  alarm: number | undefined;
  get(key: string | string[]): Promise<never> {
    const found = Array.isArray(key)
      ? new Map(key.filter((k) => this.values.has(k)).map((k) => [k, this.values.get(k)]))
      : this.values.get(key);
    return Promise.resolve(structuredClone(found) as never);
  }
  put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    const entries = typeof key === "string" ? { [key]: value } : key;
    for (const [k, v] of Object.entries(entries)) this.values.set(k, structuredClone(v));
    return Promise.resolve();
  }
  delete(key: string | string[]): Promise<never> {
    const deleted = [key].flat().filter((k) => this.values.delete(k)).length;
    return Promise.resolve((Array.isArray(key) ? deleted : deleted > 0) as never);
  }
  list<T>({ prefix, reverse = false }: { prefix: string; reverse?: boolean }) {
    const found = [...this.values].filter(([k]) => k.startsWith(prefix)).sort();
    return Promise.resolve(new Map(reverse ? found.reverse() : found) as Map<string, T>);
  }
  setAlarm(at: number): Promise<void> {
    this.alarm = at;
    return Promise.resolve();
  }
  deleteAlarm(): Promise<void> {
    this.alarm = undefined;
    return Promise.resolve();
  }
}

/** Answers every statement with nothing. */
const emptyDatabase = (() => {
  const nothing = { success: true, results: [], meta: { changes: 0 } };
  const statement = {
    bind: () => statement,
    run: () => Promise.resolve(nothing),
    all: () => Promise.resolve(nothing),
    raw: () => Promise.resolve([]),
  };
  const batch = (all: unknown[]) => Promise.resolve(all.map(() => nothing));
  return { prepare: () => statement, batch } as unknown as SqlDatabase;
})();

function startNode() {
  const sockets: MemorySocket[] = [];
  const storage = new MemoryStorage();
  const background: Promise<unknown>[] = [];
  const platform: HubPlatform<MemorySocket> = {
    storage,
    sockets: () => sockets.filter((s) => s.closedWith === undefined),
    accept: (socket) => sockets.push(socket),
    lastPingAt: () => null,
    background: (work) => background.push(work),
  };
  const hub = new Hub(platform, { db: dbFor(emptyDatabase), nodeToken: NODE_TOKEN });
  const client = new HttpHubClient(() => ({
    fetch: (url, init) => hub.fetch(new Request(url, init)),
  }));
  const upgrades: ConnectorUpgrade[] = [];
  const app = buildApp({
    ids: uuidV7IdGen,
    clock: systemClock,
    crypto: webCrypto,
    checkEnv: () => undefined,
    hub: () => client,
    openConnector: async (_env, upgrade) => {
      upgrades.push(upgrade);
      const { headers, ip } = upgrade;
      await hub.connect(new MemorySocket(), {
        version: headers.get("x-protocol-version"),
        tokenHash: headers.get(TOKEN_HASH_HEADER),
        ip,
      });
      return new Response(null, { status: 204 }); // Node cannot make one with 101
    },
    visit: () => ({ ip: "192.0.2.1", origin: "https://hub.example.com", secure: true }),
  });
  const env = { DB: emptyDatabase, NODE_TOKEN, TOTP_ENC_KEY: "", API_KEY_PEPPER: "" };
  const call = async (path: string, init: RequestInit = {}) =>
    app.request(`http://127.0.0.1${path}`, init, env);
  const connect = async (token = NODE_TOKEN) => {
    const response = await call("/node/connect", {
      headers: {
        Upgrade: "websocket",
        Authorization: `Bearer ${token}`,
        "X-Protocol-Version": String(PROTOCOL_VERSION),
        "CF-Connecting-IP": "203.0.113.66",
      },
    });
    return { response, socket: sockets.at(-1) };
  };
  return { hub, client, storage, sockets, background, upgrades, call, connect };
}

const frame = (type: string, payload: object, id?: string) =>
  JSON.stringify({ v: 1, type, ts: Date.now(), payload, ...(id === undefined ? {} : { id }) });

const HELLO = frame("hello", {
  nodeId: "test-pc",
  connectorVersion: "0.1.0",
  engine: { name: "ollama", version: "0.40.22" },
  gpu: { name: "Test GPU", vramTotalMb: 4096 },
});

const question = (): EnqueueBody => ({
  requestId: crypto.randomUUID(),
  priority: "api",
  model: "qwen3:1.7b",
  messages: [{ role: "user", content: "PROMPT-TEXT" }],
  options: { maxTokens: 16, numCtx: 4096 },
  keepAlive: "5m",
  output: { format: "events" },
});

async function online() {
  const node = startNode();
  await node.hub.start();
  const { socket } = await node.connect();
  if (socket === undefined) throw new Error("the connector was not accepted");
  await node.hub.message(socket, HELLO);
  return { ...node, socket };
}

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the app and the hub in plain Node", () => {
  it("answers, and keeps what needs a login closed", async () => {
    const { call } = startNode();
    expect(await (await call("/health")).json()).toEqual({ status: "ok" });
    expect((await call("/api/node")).status).toBe(401);
    expect((await call("/v1/models")).status).toBe(401);
  });

  it("lets a connector in with the token only, and hands the token to nobody", async () => {
    const { hub, connect, sockets, upgrades } = startNode();
    await hub.start();
    const { response } = await connect(`${NODE_TOKEN}x`);
    expect(response.status).toBe(401);
    expect(sockets).toHaveLength(0);

    await connect();
    expect(sockets).toHaveLength(1);
    expect(upgrades).toHaveLength(1);
    // The platform's address, not the one that the connector claims.
    expect(upgrades[0]?.ip).toBe("192.0.2.1");
    expect(upgrades[0]?.headers.has("authorization")).toBe(false);
    expect(upgrades[0]?.headers.get(TOKEN_HASH_HEADER)).toBe(await tokenHash(NODE_TOKEN));
  });

  it("streams an answer, and tells the connector when the client leaves", async () => {
    const { hub, client, socket, storage } = await online();
    expect(socket.sent.map(({ type }) => type)).toEqual(["hello.ack"]);
    expect(storage.alarm).toBeUndefined(); // no longer waiting for the hello
    expect(await client.state()).toMatchObject({ online: true, nodeInfo: { nodeId: "test-pc" } });

    const { body } = await client.enqueue(question());
    const request = socket.sent.at(-1);
    expect(request).toMatchObject({ type: "inference.request", payload: { model: "qwen3:1.7b" } });
    const reader = body.getReader();
    const text = new TextDecoder();
    await hub.message(socket, frame("inference.delta", { content: "ANSWER-TEXT" }, request?.id));
    let read = "";
    while (!read.includes("ANSWER-TEXT")) read += text.decode((await reader.read()).value);

    await reader.cancel();
    expect(socket.sent.at(-1)).toMatchObject({ type: "inference.cancel", id: request?.id });
    expect((await client.state()).queue).toEqual({ inFlight: 0, waiting: 0 });
  });

  it("ends the answers of a connection that closes", async () => {
    const { hub, client, socket, sockets } = await online();
    const { body } = await client.enqueue(question());
    sockets.length = 0;
    socket.readyState = 3;
    hub.closed(socket, 1006, "", false);
    expect(await new Response(body).text()).toContain("NODE_DISCONNECTED");
    expect((await client.state()).online).toBe(false);
  });

  it("closes connections of an older node token at the start", async () => {
    const node = startNode();
    await node.hub.connect(new MemorySocket(), {
      version: "1",
      tokenHash: await tokenHash("another-token"),
      ip: undefined,
    });
    await node.hub.start();
    expect(node.sockets[0]?.closedWith).toBe(4401);
  });
});
