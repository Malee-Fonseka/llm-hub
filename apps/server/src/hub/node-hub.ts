import type { DatabaseSync } from "node:sqlite";
import { CLOSE_CODES, FRAME_MAX_BYTES } from "@llm-hub/protocol";
import type { HubEndpoint } from "@llm-hub/worker/adapters/http-hub-client";
import { dbFor } from "@llm-hub/worker/db/client";
import { Hub, type ConnectorLogin } from "@llm-hub/worker/hub/hub";
import { SOCKET_OPEN, type HubSocket } from "@llm-hub/worker/hub/platform";
import { errorText, log } from "@llm-hub/worker/log";
import type { WebSocket } from "ws";
import { sqlDatabase } from "../db/sqlite-d1.js";
import { SqliteHubStorage } from "./storage.js";

/** The hub refuses a frame above 1 MiB in words. A much larger one is stopped before it is in memory. */
export const SOCKET_MAX_BYTES = 2 * FRAME_MAX_BYTES;

/** Sent when the server stops. The connector comes back, as after a lost connection. */
const GOING_AWAY = { code: 1001, reason: "server_stopping" } as const;
/** How long a connector has to answer that before its connection is cut. */
const CLOSE_WAIT_MS = 2_000;
/** What a socket that broke without a close frame is reported as. */
const ABNORMAL = 1006;

/** One connection of a connector, as the hub knows it from Cloudflare. */
class NodeSocket implements HubSocket {
  lastPingAt: number | null = null;
  private attachment: unknown = null;

  constructor(readonly ws: WebSocket) {}

  get readyState(): number {
    return this.ws.readyState;
  }
  send(text: string): void {
    // `ws` itself would drop the text without a word.
    if (this.readyState !== SOCKET_OPEN) throw new Error("the connection is not open");
    this.ws.send(text);
  }
  close(code: number, reason: string): void {
    this.ws.close(code, reason);
  }
  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

/**
 * The hub in a Node process (ADR-017), around the same `Hub` as the Durable Object.
 *
 * The hub expects that nothing else happens while it waits for its storage. A Durable Object promises
 * that; here every event gets a turn of the event loop of its own. Storage and database answer at once,
 * so Node finishes all that follows from an event before the next turn. For this, a handler in the hub
 * must not wait for anything slower.
 */
export class NodeHub implements HubEndpoint {
  private readonly sockets = new Set<NodeSocket>();
  private readonly works = new Set<Promise<unknown>>();
  private readonly storage: SqliteHubStorage;
  private hub: Hub<NodeSocket>;
  private stopping = false;

  /** `sqlite` stays the caller's: close it after `stop`. */
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly nodeToken: string,
  ) {
    this.storage = new SqliteHubStorage(sqlite, () => {
      const alarm = this.event("alarm", () => this.hub.alarm());
      this.background(alarm);
      return alarm;
    });
    this.hub = this.newHub();
  }

  private newHub(): Hub<NodeSocket> {
    return new Hub<NodeSocket>(
      {
        storage: this.storage,
        sockets: () => [...this.sockets],
        accept: (socket) => {
          this.sockets.add(socket);
        },
        lastPingAt: (socket) => socket.lastPingAt,
        background: (work) => {
          this.background(work);
        },
      },
      { db: dbFor(sqlDatabase(this.sqlite)), nodeToken: this.nodeToken },
    );
  }

  /** The app's calls (PROTO §9). */
  fetch(url: string, init?: RequestInit): Promise<Response> {
    return this.turn(() => this.hub.fetch(new Request(url, init)));
  }

  /** A connector whose token was right. */
  accept(ws: WebSocket, login: ConnectorLogin): void {
    if (this.stopping) {
      ws.terminate(); // it came in while the others were sent away
      return;
    }
    const socket = new NodeSocket(ws);
    ws.on("message", (data, isBinary) => {
      // Safe: `ws` hands out a Buffer unless `binaryType` was changed.
      const message = isBinary ? data : (data as Buffer).toString("utf8");
      if (message === "ping") {
        socket.lastPingAt = Date.now();
        if (ws.readyState === SOCKET_OPEN) ws.send("pong");
        return;
      }
      this.background(this.event("message", () => this.hub.message(socket, message)));
    });
    ws.on("close", (code, reason) => {
      const closed = () => {
        if (this.sockets.delete(socket))
          this.hub.closed(socket, code, reason.toString("utf8"), code !== ABNORMAL);
      };
      this.background(this.event("close", closed));
    });
    ws.on("error", (error) => {
      const failed = () => {
        if (this.sockets.has(socket)) this.hub.failed(socket, error);
      };
      this.background(this.event("error", failed));
    });
    const connect = async () => {
      if (this.hub.speaks(login.version)) await this.hub.connect(socket, login);
      else ws.close(CLOSE_CODES.versionUnsupported.code, CLOSE_CODES.versionUnsupported.reason);
    };
    this.background(this.event("connect", connect));
  }

  /**
   * Ends every connection, and with it the answers that are running: their clients get an error. Resolves when
   * all that has been written. Call it when no new requests can come in.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.turn(() => undefined); // what has already happened comes first
    const open = [...this.sockets].filter(({ ws }) => ws.readyState !== ws.CLOSED);
    const closed = open.map(({ ws }) => new Promise((resolve) => ws.once("close", resolve)));
    for (const socket of open) socket.close(GOING_AWAY.code, GOING_AWAY.reason);
    const cut = setTimeout(() => {
      for (const { ws } of open) ws.terminate();
    }, CLOSE_WAIT_MS);
    await Promise.all(closed);
    clearTimeout(cut);
    while (this.works.size > 0) await Promise.all(this.works);
    this.storage.stop();
  }

  private async turn<T>(work: () => T | Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve); // in the order of the calls
    });
    return work();
  }

  /** An error in one event must not end the process. The caller hears about it, too. */
  private async event(name: string, work: () => void | Promise<void>): Promise<void> {
    try {
      await this.turn(work);
    } catch (error) {
      log("error", "hub.event_failed", { event: name, error: errorText(error) });
      throw error;
    }
  }

  private background(work: Promise<unknown>): void {
    const settled = work
      .catch(() => undefined) // whoever started it has logged it
      .finally(() => this.works.delete(settled));
    this.works.add(settled);
  }
}
