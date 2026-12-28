import { once } from "node:events";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { encodeHubFrame, type HubFrameInput } from "@llm-hub/protocol";
import { WebSocketServer, type WebSocket } from "ws";
import type { Config } from "../src/config.js";
import type { HubClientTimings } from "../src/hub/client.js";
import { createLogger, type Logger } from "../src/log.js";
import { logWatch, TOKEN } from "./log-guard.js";

export * from "./fake-ollama.js";
export { TOKEN };

export const FAST: HubClientTimings = {
  pingIntervalMs: 40,
  pongTimeoutMs: 150,
  helloAckTimeoutMs: 200,
  handshakeTimeoutMs: 1_000,
  closeTimeoutMs: 100,
  backoff: { baseMs: 10, factor: 2, capMs: 40, stableResetMs: 60_000 },
};

/** A FIFO whose `next()` waits for the next item, with a timeout. */
export class Queue<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((item: T) => void)[] = [];

  push(item: T): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
    else this.items.push(item);
  }

  get size(): number {
    return this.items.length;
  }

  next(timeoutMs = 2_000): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`nothing arrived within ${String(timeoutMs)} ms`));
      }, timeoutMs);
      this.waiters.push((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }
}

export interface HubConnection {
  readonly socket: WebSocket;
  readonly headers: IncomingHttpHeaders;
  /** Text frames from the connector, except `ping`. */
  readonly messages: Queue<string>;
  readonly closed: Promise<{ code: number; reason: string }>;
  pings: number;
  send(frame: HubFrameInput): void;
  /** Reads `hello` and answers `hello.ack` (metrics every 30 s unless given). */
  accept(metricsIntervalMs?: number): Promise<unknown>;
  /**
   * The next frame whose type is one of `types`. Frames of other types are kept for later
   * `nextOf` calls (not for `messages`), so the order of unrelated frames does not matter.
   */
  nextOf(...types: string[]): Promise<TestFrame>;
}

/** A connector frame as the fake hub sees it (already JSON-parsed, not validated). */
export interface TestFrame {
  readonly type: string;
  readonly id?: string;
  readonly payload: Record<string, unknown>;
}

export interface FakeHub {
  readonly url: string;
  readonly connections: Queue<HubConnection>;
  /** Headers of every upgrade attempt, accepted or not. */
  readonly attempts: IncomingHttpHeaders[];
  /** When set, upgrades are answered with this HTTP status instead of 101. */
  rejectStatus: number | undefined;
  autoPong: boolean;
  close(): Promise<void>;
}

export async function startFakeHub(): Promise<FakeHub> {
  const connections = new Queue<HubConnection>();
  const attempts: IncomingHttpHeaders[] = [];
  const hub: Omit<FakeHub, "url" | "close"> = {
    connections,
    attempts,
    rejectStatus: undefined,
    autoPong: true,
  };
  const wss = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (info, callback) => {
      attempts.push(info.req.headers);
      if (hub.rejectStatus === undefined) callback(true);
      else callback(false, hub.rejectStatus);
    },
  });
  await once(wss, "listening");
  const { port } = wss.address() as AddressInfo;

  wss.on("connection", (socket, request) => {
    const messages = new Queue<string>();
    const skipped: TestFrame[] = [];
    const connection: HubConnection = {
      socket,
      headers: request.headers,
      messages,
      pings: 0,
      closed: new Promise((resolve) => {
        socket.on("close", (code, reason) => {
          resolve({ code, reason: reason.toString() });
        });
      }),
      send(frame) {
        socket.send(encodeHubFrame(frame));
      },
      async accept(metricsIntervalMs = 30_000) {
        const hello: unknown = JSON.parse(await messages.next());
        connection.send({
          type: "hello.ack",
          payload: { hubTime: Date.now(), config: { metricsIntervalMs, maxConcurrency: 1 } },
        });
        return hello;
      },
      async nextOf(...types) {
        const index = skipped.findIndex((f) => types.includes(f.type));
        const [kept] = index === -1 ? [] : skipped.splice(index, 1);
        if (kept) return kept;
        for (;;) {
          const frame = JSON.parse(await messages.next()) as TestFrame;
          if (types.includes(frame.type)) return frame;
          skipped.push(frame);
        }
      },
    };
    socket.on("message", (data) => {
      const text = (data as Buffer).toString("utf8");
      if (text === "ping") {
        connection.pings += 1;
        if (hub.autoPong) socket.send("pong");
        return;
      }
      messages.push(text);
    });
    connections.push(connection);
  });

  return Object.assign(hub, {
    url: `ws://127.0.0.1:${String(port)}/node/connect`,
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => {
        wss.close(() => {
          resolve();
        });
      });
    },
  });
}

/** What `nvidia-smi` prints for the PROTO §8 query. */
export const NVIDIA_SMI_LINE = "NVIDIA GeForce GTX 1650, 0, 0, 4096, 41.97, 11.93\r\n";

/** A logger whose JSON lines are collected for assertions. */
export function captureLogger(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const log = createLogger("debug", {
    write(line: string) {
      lines.push(line);
      logWatch.see(line);
    },
  });
  return { log, lines };
}

/** Without a built page: only the tests of the page build it. */
export const PAGE_DIR = "no-such-folder";

export function testConfig(hubUrl: string, ollamaUrl: string): Config {
  return {
    hubUrl,
    nodeToken: TOKEN,
    nodeId: "test-pc",
    ollamaUrl,
    logLevel: "debug",
    modelSources: [],
    parallelRequests: 1,
    historyFile: undefined,
    localPort: undefined,
    localAddress: "127.0.0.1",
  };
}
