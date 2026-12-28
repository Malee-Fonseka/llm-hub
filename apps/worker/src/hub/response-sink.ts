import type { HubEvent, HubRejection, InternalCode } from "@llm-hub/protocol";
import { log } from "../log.js";
import { publicError } from "../openai/errors.js";
import type { ResponseEncoder } from "./encoders/index.js";
import type { EventSink } from "./inference.js";
import { UnreadLimit, type UnreadAnswer } from "./unread-limit.js";

const bytes = new TextEncoder();

export function rejection(status: number, body: HubRejection): Response {
  return Response.json(body, { status });
}

/** Turns one request's events into the client's HTTP response, in the requested format. */
export class ResponseSink implements EventSink, UnreadAnswer {
  /** Resolves when the response may start (see `ResponseEncoder.deferred`). Never rejects. */
  readonly response: Promise<Response>;
  private readonly resolve: (response: Response) => void;
  private controller!: ReadableStreamDefaultController<Uint8Array>; // set by `start`, synchronously
  private readonly stream: ReadableStream<Uint8Array>;
  private started = false;
  private closed = false;

  constructor(
    private readonly encoder: ResponseEncoder,
    private readonly onCancel: () => void,
    /** The hub writes this request's `record`, so the Worker must not log a failure again. */
    private readonly logged: boolean,
    /** Shared by all answers of the hub. */
    private readonly limit = new UnreadLimit(),
  ) {
    let resolve!: (response: Response) => void; // set by the Promise constructor, synchronously
    this.response = new Promise((r) => {
      resolve = r;
    });
    this.resolve = resolve;
    this.stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        cancel: onCancel,
      },
      { highWaterMark: 0, size: (piece?: Uint8Array) => piece?.byteLength ?? 0 },
    );
    if (!encoder.deferred) this.start();
  }

  event(event: HubEvent): void {
    if (this.closed) return;
    if (!this.started && event.type === "error") {
      const { code, message } = event;
      this.refuse(code, message);
      return;
    }
    const text = this.encoder.encode(event);
    if (text === "") return;
    this.start();
    this.write(text);
  }

  /** Only a write shows that the client has gone. */
  keepAlive(): void {
    if (this.closed || this.encoder.keepAlive === undefined) return;
    this.write(this.encoder.keepAlive);
  }

  get unread(): number {
    return Math.max(0, -(this.controller.desiredSize ?? 0));
  }

  /** Too much waits for this client. It sees a connection that breaks. */
  cutOff(): void {
    log("warn", "hub.client_too_slow", { unreadBytes: this.unread });
    this.closed = true;
    this.controller.error(new Error("the client does not read its answer"));
    // As if it had left. Later, because this can happen in the middle of another request's event.
    queueMicrotask(this.onCancel);
  }

  private write(text: string): void {
    this.limit.check(this);
    if (this.closed) return;
    try {
      this.controller.enqueue(bytes.encode(text));
    } catch (error) {
      // The client cancelled the stream; the manager hears about it through `cancel()`.
      this.closed = true;
      log("debug", "hub.stream_write_failed", { error: String(error) });
    }
  }

  close(): void {
    if (this.closed) return;
    if (!this.started) {
      // Cancelled before the response started: nobody is waiting, but the call must still end.
      this.refuse("CANCELLED", "Request cancelled");
      return;
    }
    this.closed = true;
    try {
      this.controller.close();
    } catch (error) {
      log("debug", "hub.stream_close_failed", { error: String(error) });
    }
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    this.resolve(
      new Response(this.stream, {
        headers: { "Content-Type": this.encoder.contentType, "Cache-Control": "no-store" },
      }),
    );
  }

  private refuse(code: InternalCode, message: string): void {
    this.closed = true;
    const { httpStatus } = publicError(code);
    this.resolve(rejection(httpStatus, { code, message, logged: this.logged }));
  }
}
