import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { systemClock } from "@llm-hub/worker/adapters/clock";
import { webCrypto } from "@llm-hub/worker/adapters/crypto";
import { HttpHubClient } from "@llm-hub/worker/adapters/http-hub-client";
import { uuidV7IdGen } from "@llm-hub/worker/adapters/id";
import { appService, keyService } from "@llm-hub/worker/composition";
import { dbFor } from "@llm-hub/worker/db/client";
import { models } from "@llm-hub/worker/db/schema";
import type { Settings } from "@llm-hub/worker/settings";
import { afterAll, afterEach, vi } from "vitest";
import { WebSocket } from "ws";
import { Pages } from "../src/pages.js";
import { LlmHubServer } from "../src/server.js";
import { NODE_TOKEN } from "./secrets.js";

// The server of these tests, with a small web app, and a connector that speaks to it over a real WebSocket.

export const MIGRATIONS = fileURLToPath(new URL("../../worker/migrations", import.meta.url).href);
export const ORIGIN = "https://hub.example.com";
export const VISITOR = "192.0.2.1";
/** What the installation's own proxy adds to every request. */
export const PROXY = { "X-Forwarded-For": VISITOR, "X-Forwarded-Proto": "https" };

const root = mkdtempSync(join(tmpdir(), "llm-hub-server-test-"));
let count = 0;
export const newFile = () => join(root, `${String(++count)}.db`);

export const WEB = join(root, "web");
mkdirSync(join(WEB, "assets"), { recursive: true });
writeFileSync(join(WEB, "index.html"), "<title>llm-hub</title>");
writeFileSync(join(WEB, "assets/app.js"), "start();");
writeFileSync(join(WEB, "_headers"), "for Cloudflare");
writeFileSync(join(root, "secret.txt"), "not a page");

/** Runs after the test, the last one first. */
export const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

export const settings = {
  PUBLIC_URL: ORIGIN,
  NODE_TOKEN,
  TOTP_ENC_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  API_KEY_PEPPER: "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=",
  HOST: "127.0.0.1",
  PORT: 0,
  BACKUP_FOLDER: join(root, "backups"),
};

export async function start(file = newFile(), publicUrl = ORIGIN) {
  const server = await LlmHubServer.start({
    settings: { ...settings, PUBLIC_URL: publicUrl, DATABASE_FILE: file },
    pages: new Pages(WEB),
    migrations: MIGRATIONS,
  });
  undo.push(() => server.stop());
  return {
    server,
    file,
    port: server.port,
    db: server.sqlite,
    client: new HttpHubClient(() => server.hub),
    stop: () => server.stop(),
  };
}

interface Frame {
  readonly type: string;
  readonly id: string;
  readonly payload: Record<string, unknown>;
}
export const frame = (type: string, payload: object, id?: string) =>
  JSON.stringify({ v: 1, type, ts: Date.now(), payload, ...(id === undefined ? {} : { id }) });
export const HELLO = frame("hello", {
  nodeId: "test-pc",
  connectorVersion: "0.1.0",
  engine: { name: "ollama", version: "0.40.22" },
  gpu: { name: "Test GPU", vramTotalMb: 4096 },
});
export const inventory = (...names: string[]) =>
  frame("node.inventory", {
    models: names.map((name) => ({ name, sizeBytes: 1, modifiedAt: 1 })),
  });

/** With what the proxy says about the visitor. */
export const headersFor = (more: Record<string, string> = {}) => ({
  ...PROXY,
  Authorization: `Bearer ${NODE_TOKEN}`,
  "X-Protocol-Version": "1",
  ...more,
});

/** A connector over a real WebSocket. */
export async function connect({ port }: { readonly port: number }, more?: Record<string, string>) {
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
export async function online(site: { readonly port: number }) {
  const connector = await connect(site);
  connector.ws.send(HELLO);
  await connector.next("hello.ack");
  return connector;
}
export const socketOf = (ws: WebSocket) => (ws as unknown as { readonly _socket: Socket })._socket;

export const MODEL = "qwen3:1.7b";

/** Makes the model available, and a key for it. */
export async function newKey(env: Settings): Promise<string> {
  const row = { name: MODEL, installed: true, exposed: true, updatedAt: Date.now() };
  await dbFor(env.DB).insert(models).values(row);
  const deps = { ids: uuidV7IdGen, clock: systemClock, crypto: webCrypto };
  const { id } = await appService(env, deps).create("test", null, "");
  const all = { allowedModels: null, rpmLimit: 1000, monthlyTokenQuota: null, expiresAt: null };
  return (await keyService(env, deps).create(id, { name: "test", ...all }, "")).key;
}

/** Asks for a streamed answer. */
export function ask(port: number, key: string, options: RequestOptions = {}) {
  const request = httpRequest({
    port,
    path: "/v1/chat/completions",
    method: "POST",
    agent: false,
    ...options,
    headers: { ...PROXY, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  });
  request.on("error", () => undefined); // tests break connections
  const answer = once(request, "response").then(([message]) => {
    (message as IncomingMessage).on("error", () => undefined);
    return message as IncomingMessage;
  });
  answer.catch(() => undefined);
  const messages = [{ role: "user", content: "PROMPT-TEXT" }];
  request.end(JSON.stringify({ model: MODEL, stream: true, messages }));
  return { request, answer };
}
