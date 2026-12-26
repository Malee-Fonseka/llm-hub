import { env, exports } from "cloudflare:workers";

/** A connector played by the test: a real upgrade through the Worker entrypoint. */
export interface TestConnector {
  readonly response: Response;
  readonly ws: WebSocket;
  /** Next text frame, JSON-parsed. */
  next(timeoutMs?: number): Promise<{ type: string; payload: Record<string, unknown> }>;
  /** Resolves with the close code the hub sent (or the client saw). */
  readonly closed: Promise<{ code: number; reason: string }>;
  send(frame: unknown): void;
  /** Sends `hello` and waits for `hello.ack`. */
  hello(
    payload?: Record<string, unknown>,
  ): Promise<{ type: string; payload: Record<string, unknown> }>;
}

export const HELLO = {
  nodeId: "test-pc",
  connectorVersion: "0.1.0",
  engine: { name: "ollama", version: "0.40.22" },
  gpu: { name: "Test GPU", vramTotalMb: 4096 },
};

export function frame(type: string, payload: unknown, extra: Record<string, unknown> = {}) {
  return { v: 1, type, ts: Date.now(), payload, ...extra };
}

export function connectRequest(
  headers: Record<string, string> = {},
  url = "https://llm-hub.test/node/connect",
): Request {
  return new Request(url, {
    headers: {
      Upgrade: "websocket",
      Authorization: `Bearer ${env.NODE_TOKEN}`,
      "X-Protocol-Version": "1",
      ...headers,
    },
  });
}

const open: WebSocket[] = [];

/** Opens a connector socket. Throws if the upgrade was not answered with 101. */
export async function connect(headers: Record<string, string> = {}): Promise<TestConnector> {
  const response = await exports.default.fetch(connectRequest(headers));
  const ws = response.webSocket;
  if (response.status !== 101 || ws === null) {
    throw new Error(`expected 101, got ${String(response.status)}`);
  }
  const queue: string[] = [];
  const waiters: ((text: string) => void)[] = [];
  ws.addEventListener("message", (event) => {
    const text = typeof event.data === "string" ? event.data : "";
    const waiter = waiters.shift();
    if (waiter) waiter(text);
    else queue.push(text);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener("close", (event) => {
      resolve({ code: event.code, reason: event.reason });
    });
  });
  ws.accept();
  open.push(ws);

  const next: TestConnector["next"] = async (timeoutMs = 2_000) => {
    const queued = queue.shift();
    const text =
      queued ??
      (await new Promise<string>((resolve, reject) => {
        const waiter = (value: string) => {
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1); // the next frame is for the next call
          reject(new Error(`no frame within ${String(timeoutMs)} ms`));
        }, timeoutMs);
        waiters.push(waiter);
      }));
    return JSON.parse(text) as { type: string; payload: Record<string, unknown> };
  };
  const send = (value: unknown) => {
    ws.send(typeof value === "string" ? value : JSON.stringify(value));
  };
  return {
    response,
    ws,
    next,
    closed,
    send,
    async hello(payload = HELLO) {
      send(frame("hello", payload));
      return next();
    },
  };
}

/** Closes every socket the tests opened (call in afterEach). */
export function closeAll(): void {
  for (const ws of open.splice(0)) {
    try {
      ws.close(1000, "test-end");
    } catch {
      // already closed by the hub
    }
  }
}

/** Polls `check` until it stops throwing (the hub handles frames asynchronously). */
export async function eventually<T>(check: () => Promise<T>, timeoutMs = 2_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() - start > timeoutMs) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}
