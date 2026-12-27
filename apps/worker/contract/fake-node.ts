import { once } from "node:events";
import { WebSocket, type ClientOptions } from "ws";

// The owner's PC as `/v1` sees it: a connector that logs in over a real WebSocket
// (CONNECTOR_PROTOCOL) and answers what the test tells it to.

interface Frame {
  readonly type: string;
  readonly id?: string;
  readonly payload: Record<string, unknown>;
}

export interface InferenceRequest {
  readonly id: string;
  readonly payload: Record<string, unknown>;
}

const HELLO = {
  nodeId: "contract-pc",
  connectorVersion: "0.1.0",
  engine: { name: "ollama", version: "0.40.22" },
  gpu: { name: "Test GPU", vramTotalMb: 4096 },
};

/** Long enough for a loaded CI machine; a passing test never waits this long. */
const FRAME_TIMEOUT_MS = 10_000;

export class FakeNode {
  private readonly frames: Frame[] = [];
  private wake: (() => void) | undefined;

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (data: Buffer) => {
      this.frames.push(JSON.parse(data.toString("utf8")) as Frame);
      this.wake?.();
    });
  }

  /** Connects and waits until the hub has accepted the login. */
  static async connect(baseUrl: URL, token: string, maxConcurrency = 1): Promise<FakeNode> {
    const url = new URL("/node/connect", baseUrl);
    url.protocol = "ws:";
    // `closeTimeout` is in ws 8.23 but not in @types/ws yet.
    const options: ClientOptions & { closeTimeout: number } = {
      headers: { Authorization: `Bearer ${token}`, "X-Protocol-Version": "1" },
      closeTimeout: 2_000,
    };
    const ws = new WebSocket(url.href, options);
    const node = new FakeNode(ws);
    await once(ws, "open");
    node.send("hello", { ...HELLO, maxConcurrency });
    await node.next("hello.ack");
    return node;
  }

  /** The next frame of this type; others are skipped. */
  async next(type: string): Promise<Frame> {
    const deadline = Date.now() + FRAME_TIMEOUT_MS;
    for (;;) {
      const frame = this.frames.shift();
      if (frame?.type === type) return frame;
      if (frame !== undefined) continue;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`no ${type} frame within ${String(FRAME_TIMEOUT_MS)} ms`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  async nextRequest(): Promise<InferenceRequest> {
    const { id, payload } = await this.next("inference.request");
    if (id === undefined) throw new Error("inference.request without an id");
    return { id, payload };
  }

  delta(id: string, content: string): void {
    this.send("inference.delta", { content }, id);
  }

  done(id: string, finishReason: "stop" | "length" = "stop"): void {
    const usage = { promptTokens: 12, completionTokens: 3 };
    this.send("inference.done", { finishReason, usage, timings: { totalMs: 5 } }, id);
  }

  /** Plays the model for one request: these pieces, then done. */
  async answer(...pieces: string[]): Promise<InferenceRequest> {
    const request = await this.nextRequest();
    for (const piece of pieces) this.delta(request.id, piece);
    this.done(request.id);
    return request;
  }

  /** Sends a frame that a real connector never would. */
  sendRaw(type: string, payload: object, id?: string): void {
    this.send(type, payload, id);
  }

  /** The connection breaks, without a goodbye. */
  async drop(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    const closed = once(this.ws, "close");
    this.ws.terminate();
    await closed;
  }

  /** Says goodbye and returns the code the hub answered with (1006: it did not answer). */
  async close(code = 1000): Promise<number> {
    const closed = once(this.ws, "close");
    this.ws.close(code, "shutdown");
    const [answer] = (await closed) as [number];
    return answer;
  }

  private send(type: string, payload: object, id?: string): void {
    const frame = { v: 1, type, ts: Date.now(), payload, ...(id === undefined ? {} : { id }) };
    this.ws.send(JSON.stringify(frame));
  }
}
