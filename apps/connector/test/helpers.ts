import { once } from "node:events";
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { encodeHubFrame, type HubFrameInput } from "@llm-hub/protocol";
import { WebSocketServer, type WebSocket } from "ws";
import type { Config } from "../src/config.js";
import type { HubClientTimings } from "../src/hub/client.js";
import { createLogger, type Logger } from "../src/log.js";
import { logWatch, TOKEN } from "./log-guard.js";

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

/** What a scripted `/api/chat` or `/api/pull` handler gets. */
export interface ChatCall {
  readonly body: unknown;
  readonly response: ServerResponse;
  /** Resolves when the client closed the connection before the response ended (an abort). */
  readonly aborted: Promise<void>;
}

/** A scripted JSON answer; `status` defaults to 200. */
export interface JsonReply {
  readonly status?: number;
  readonly body: unknown;
}

export interface FakeOllama {
  readonly url: string;
  /** Bodies of every `/api/chat` request, in order. */
  readonly chatBodies: unknown[];
  /** Model names of every `/api/show` request, in order. */
  readonly showCalls: string[];
  /** Replace to script `/api/chat`. Default: one "Hello" answer. */
  chat: (call: ChatCall) => void | Promise<void>;
  /** Replace to script `GET /api/tags`. Default: `qwen3:1.7b` only. */
  tags: () => JsonReply;
  /** Replace to script `POST /api/show`. Default: details of a qwen3 model. */
  show: (model: string) => JsonReply;
  /** Replace to script `GET /api/ps`. Default: nothing loaded. */
  ps: () => JsonReply;
  /** Bodies of every `/api/generate` request, in order. */
  readonly generateBodies: unknown[];
  /** Replace to script `POST /api/generate`. Default: an unload that worked. */
  generate: (body: { model: string }) => JsonReply | Promise<JsonReply>;
  /** Bodies of every `/api/pull` request, in order. */
  readonly pullBodies: unknown[];
  /** Replace to script `POST /api/pull`. Default: done at once. */
  pull: (call: ChatCall) => void | Promise<void>;
  /** Replace to script `DELETE /api/delete`. Default: an empty 200, like Ollama. */
  remove: (body: { model: string }) => JsonReply;
  close(): Promise<void>;
}

/** An `/api/tags` entry shaped like Ollama 0.40.22's. */
export function tagEntry(
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    model: name,
    modified_at: "2026-12-16T06:58:12.893465406Z",
    size: 1_359_293_444,
    digest: `digest-${name}`,
    details: {
      parent_model: "",
      format: "gguf",
      family: "qwen3",
      families: ["qwen3"],
      parameter_size: "2.0B",
      quantization_level: "Q4_K_M",
    },
    ...extra,
  };
}

/** An `/api/show` answer shaped like Ollama 0.40.22's (trimmed). */
export function showBody(arch = "qwen3", contextLength = 40_960): Record<string, unknown> {
  return {
    license: "Apache License",
    template: "{{ .Prompt }}",
    details: { format: "gguf", family: arch },
    model_info: {
      "general.architecture": arch,
      "general.parameter_count": 2_031_739_904,
      [`${arch}.context_length`]: contextLength,
      [`${arch}.block_count`]: 28,
    },
    capabilities: ["completion", "tools", "thinking"],
    modified_at: "2026-12-16T06:58:12.893465406Z",
  };
}

export const NS = 1_000_000;

/** What `nvidia-smi` prints for the PROTO §8 query. */
export const NVIDIA_SMI_LINE = "NVIDIA GeForce GTX 1650, 0, 0, 4096, 41.97, 11.93\r\n";

/** Writes NDJSON lines; `gapMs` pauses between lines so chunks arrive separately. */
export async function writeLines(
  response: ServerResponse,
  lines: readonly unknown[],
  gapMs = 0,
): Promise<void> {
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  for (const line of lines) {
    if (response.destroyed) return;
    response.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
    if (gapMs > 0) await sleep(gapMs);
  }
  response.end();
}

export function finalLine(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message: { role: "assistant", content: "" },
    done: true,
    done_reason: "stop",
    prompt_eval_count: 12,
    eval_count: 3,
    total_duration: 1_900 * NS,
    load_duration: 10 * NS,
    prompt_eval_duration: 20 * NS,
    eval_duration: 80 * NS,
    ...extra,
  };
}

export const contentLine = (content: string, thinking?: string): Record<string, unknown> => ({
  message: { role: "assistant", content, ...(thinking === undefined ? {} : { thinking }) },
  done: false,
});

/** Fake Ollama: `/api/version`, and scriptable `/api/chat`, `/api/tags`, `/api/show`, `/api/ps`, `/api/generate`, `/api/pull`, `/api/delete`. */
export async function startFakeOllama(version = "0.40.22", port = 0): Promise<FakeOllama> {
  const chatBodies: unknown[] = [];
  const showCalls: string[] = [];
  const generateBodies: unknown[] = [];
  const pullBodies: unknown[] = [];
  const fake: Omit<FakeOllama, "url" | "close"> = {
    chatBodies,
    showCalls,
    generateBodies,
    pullBodies,
    chat: ({ response }) =>
      writeLines(response, [contentLine("Hel"), contentLine("lo"), finalLine()]),
    tags: () => ({ body: { models: [tagEntry("qwen3:1.7b")] } }),
    show: () => ({ body: showBody() }),
    ps: () => ({ body: { models: [] } }),
    generate: () => ({ body: { response: "", done: true, done_reason: "unload" } }),
    pull: ({ response }) => writeLines(response, [{ status: "success" }]),
    remove: () => ({ body: "" }),
  };
  const reply = (response: ServerResponse, { status = 200, body }: JsonReply) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const server: Server = createServer((request, response) => {
    if (request.url === "/api/version") {
      reply(response, { body: { version } });
      return;
    }
    if (request.url === "/api/tags" && request.method === "GET") {
      reply(response, fake.tags());
      return;
    }
    if (request.url === "/api/ps" && request.method === "GET") {
      reply(response, fake.ps());
      return;
    }
    if (request.url === "/api/show" && request.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const { model } = JSON.parse(Buffer.concat(parts).toString("utf8")) as { model: string };
        showCalls.push(model);
        reply(response, fake.show(model));
      });
      return;
    }
    if (request.url === "/api/generate" && request.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as { model: string };
        generateBodies.push(body);
        void Promise.resolve(fake.generate(body)).then((answer) => {
          reply(response, answer);
        });
      });
      return;
    }
    if (request.url === "/api/delete" && request.method === "DELETE") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as { model: string };
        reply(response, fake.remove(body));
      });
      return;
    }
    const isPull = request.url === "/api/pull";
    if ((isPull || request.url === "/api/chat") && request.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
        (isPull ? pullBodies : chatBodies).push(body);
        const aborted = new Promise<void>((resolve) => {
          response.on("close", () => {
            if (!response.writableEnded) resolve();
          });
        });
        void (isPull ? fake.pull : fake.chat)({ body, response, aborted });
      });
      return;
    }
    response.writeHead(404).end();
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return Object.assign(fake, {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  });
}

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

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
