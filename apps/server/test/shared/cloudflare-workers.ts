import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { WebSocket } from "ws";
import { openDatabase } from "../../src/db/open.js";
import { sqlDatabase } from "../../src/db/sqlite-d1.js";
import { MIGRATIONS, startSite } from "../site.js";

// Takes the place of `cloudflare:workers` when the Worker's tests run in Node (vitest.shared.config.ts). Every test
// file has a database and a hub of its own. A connector comes in through a real WebSocket.

const ORIGIN = "https://llm-hub.test";

const folder = mkdtempSync(join(tmpdir(), "llm-hub-shared-test-"));
export const sqlite = openDatabase({
  file: join(folder, "hub.db"),
  migrations: MIGRATIONS,
});
const database = sqlDatabase(sqlite);

// Test values, as in the Worker's vitest.config.ts.
const secrets = {
  NODE_TOKEN: "test-node-token-0123456789abcdef-0123456789",
  TOTP_ENC_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  API_KEY_PEPPER: "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=",
};

export const env = {
  /** With two methods of D1 that only tests use. */
  DB: {
    ...database,
    prepare: (sql: string) => {
      const statement = database.prepare(sql);
      return Object.assign(statement, {
        first: async () => (await statement.all()).results[0] ?? null,
      });
    },
    exec: (sql: string) => {
      sqlite.exec(sql);
      return Promise.resolve();
    },
  },
  NODE_HUB: { idFromName: () => ({}), get: () => site.hub },
  ASSETS: { fetch: () => Promise.reject(new Error("there are no assets in these tests")) },
  ...secrets,
};

const site = await startSite(sqlite, env, {
  origin: ORIGIN,
  // The tests of the address and of the HTTPS check speak to the app like to Cloudflare's.
  visit: ({ url, headers }) => {
    const { origin, protocol, hostname } = new URL(url);
    const local = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(hostname);
    const visitor = headers.get("cf-visitor")?.includes('"http"') === true;
    return {
      ip: headers.get("cf-connecting-ip") ?? undefined,
      origin,
      secure: local || (protocol === "https:" && !visitor),
    };
  },
});
export const nodeHub = site.hub;

afterAll(async () => {
  await site.stop();
  sqlite.close();
  rmSync(folder, { recursive: true, force: true });
});

/** The connector's end. Like Cloudflare's, it keeps its events until `accept`. */
class ClientSocket {
  private readonly early: [type: string, event: unknown][] = [];
  private readonly listeners: [type: string, listener: (event: unknown) => void][] = [];
  private accepted = false;

  constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      this.emit("message", event);
    });
    ws.addEventListener("close", (event) => {
      this.emit("close", event);
    });
  }
  private emit(type: string, event: unknown): void {
    if (!this.accepted) this.early.push([type, event]);
    else for (const [t, listener] of this.listeners) if (t === type) listener(event);
  }
  get readyState(): number {
    return this.ws.readyState;
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push([type, listener]);
  }
  accept(): void {
    this.accepted = true;
    for (const [type, event] of this.early.splice(0)) this.emit(type, event);
  }
  send(data: string | Uint8Array): void {
    this.ws.send(data);
  }
  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }
}

function connect(request: Request): Promise<unknown> {
  const headers = Object.fromEntries(request.headers);
  delete headers.upgrade; // `ws` writes its own
  const ws = new WebSocket(`ws://127.0.0.1:${String(site.port)}${new URL(request.url).pathname}`, {
    headers,
  });
  const webSocket = new ClientSocket(ws);
  return new Promise((resolve, reject) => {
    ws.on("open", () => {
      resolve({ status: 101, webSocket });
    });
    ws.on("error", reject);
    ws.on("unexpected-response", (_request, incoming) => {
      const pieces: Buffer[] = [];
      incoming.on("data", (piece: Buffer) => pieces.push(piece));
      incoming.on("end", () => {
        resolve(new Response(Buffer.concat(pieces), { status: incoming.statusCode ?? 0 }));
      });
    });
  });
}

/** The Worker's entry. */
export const exports = {
  default: {
    fetch: (request: Request) =>
      request.headers.has("upgrade") && request.url.startsWith(ORIGIN)
        ? connect(request)
        : site.fetch(request),
  },
};
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- only a base class for NodeHub
export class DurableObject {}

// Node wants to be told that a stream may be sent as a body; Cloudflare does not.
globalThis.Request = class extends Request {
  constructor(input: string | URL | Request, init?: RequestInit) {
    super(input, { duplex: "half", ...init });
  }
};
