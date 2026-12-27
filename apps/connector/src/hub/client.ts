import {
  CLOSE_CODES,
  closeAction,
  encodeConnectorFrame,
  FRAME_MAX_BYTES,
  FrameEncodeError,
  parseHubFrame,
  PROTOCOL_VERSION,
  type CloseAction,
  type ConnectorFrameInput,
  type helloPayload,
} from "@llm-hub/protocol";
import { WebSocket, type ClientOptions, type RawData } from "ws";
import type { z } from "zod";
import type { Dispatcher } from "../dispatcher.js";
import type { Logger } from "../log.js";
import { backoffDelay, DEFAULT_BACKOFF, type BackoffPolicy } from "./backoff.js";
import { Heartbeat } from "./heartbeat.js";

export type HelloPayload = z.input<typeof helloPayload>;

export interface HubClientTimings {
  readonly pingIntervalMs: number;
  readonly pongTimeoutMs: number;
  /** Close and reconnect when no `hello.ack` arrives this long after open. */
  readonly helloAckTimeoutMs: number;
  /** WebSocket opening handshake (TCP + TLS + upgrade). */
  readonly handshakeTimeoutMs: number;
  /** After we close: how long the hub may take to confirm it before the socket is destroyed. */
  readonly closeTimeoutMs: number;
  readonly backoff: BackoffPolicy;
}

export const DEFAULT_TIMINGS: HubClientTimings = {
  pingIntervalMs: 20_000,
  pongTimeoutMs: 45_000,
  helloAckTimeoutMs: 15_000,
  handshakeTimeoutMs: 15_000,
  closeTimeoutMs: 1_000, // `docker stop` kills after 10 s, quitting Docker Desktop after about 3 s
  backoff: DEFAULT_BACKOFF,
};

export interface HubClientOptions {
  readonly url: string;
  readonly token: string;
  /** Built before every connection attempt. */
  readonly hello: () => Promise<HelloPayload>;
  readonly dispatcher: Dispatcher;
  readonly log: Logger;
  /** A connection, or an attempt to connect, ended: its close code or the HTTP status. */
  readonly onEnd?: (code: number) => void;
  readonly random?: () => number;
  readonly timings?: Partial<HubClientTimings>;
}

/** Why `run()` returned. */
export type HubClientOutcome =
  /** 4401 / 4426 or HTTP 401 / 403 on upgrade: a config problem. Exit non-zero. */
  | { readonly kind: "exit"; readonly code: number; readonly reason: string }
  /** 4000: a newer connector took over (BACKLOG D1). Stay running, do not reconnect. */
  | { readonly kind: "stay_down" }
  /** `stop()` was called. */
  | { readonly kind: "stopped" };

/** How one connection attempt ended. */
interface SessionEnd {
  readonly code: number;
  readonly reason: string;
  /** Set when the server answered the upgrade with an HTTP status instead of 101. */
  readonly httpStatus: number | undefined;
  /** The connection was up (after `hello.ack`) for at least `stableResetMs`. */
  readonly stable: boolean;
}

/**
 * The connector's action for an ended session. HTTP 401 means a bad token and 403 a refused
 * scheme (`https_required`); retrying cannot fix either. Anything else at upgrade time (404 before
 * the route exists, 5xx) is retried.
 */
export function sessionAction(end: Pick<SessionEnd, "code" | "httpStatus">): CloseAction {
  if (end.httpStatus !== undefined) {
    return end.httpStatus === 401 || end.httpStatus === 403 ? "exit" : "reconnect";
  }
  return closeAction(end.code);
}

export interface HubStatus {
  /** `replaced`: another connector took the place, and this one waits to be restarted. */
  readonly state: "connecting" | "connected" | "replaced";
  readonly since: number;
}

/** Holds the one WebSocket to the hub and reconnects it (CONNECTOR_PROTOCOL.md §1–§3). */
export class HubClient {
  private readonly timings: HubClientTimings;
  private readonly random: () => number;
  private socket: WebSocket | undefined;
  private ready = false;
  private current: HubStatus = { state: "connecting", since: Date.now() };
  private stopping = false;
  private wakeSleep: (() => void) | undefined;

  constructor(private readonly options: HubClientOptions) {
    this.timings = { ...DEFAULT_TIMINGS, ...options.timings };
    this.random = options.random ?? Math.random;
  }

  /** True after `hello.ack`, until the socket closes. */
  get isReady(): boolean {
    return this.ready;
  }

  get status(): HubStatus {
    return this.current;
  }

  /** Connects and reconnects until a close code says otherwise or `stop()` is called. */
  async run(): Promise<HubClientOutcome> {
    const { log } = this.options;
    let attempt = 0;
    while (!this.stopping) {
      const end = await this.connectOnce();
      // stop() may have run while we awaited; read the field through a call so TS does not narrow it.
      if (this.isStopping()) break;

      this.options.onEnd?.(end.httpStatus ?? end.code);
      const action = sessionAction(end);
      const details = { code: end.code, reason: end.reason, httpStatus: end.httpStatus };
      if (action === "exit") {
        log.fatal(details, "hub refused the connector; check NODE_TOKEN, HUB_URL and versions");
        return { kind: "exit", code: end.httpStatus ?? end.code, reason: end.reason };
      }
      if (action === "stay_down") {
        this.current = { state: "replaced", since: Date.now() };
        log.warn(details, "replaced by a newer connector; not reconnecting until restarted");
        return { kind: "stay_down" };
      }

      if (end.stable) attempt = 0;
      const delayMs = backoffDelay(attempt, this.random, this.timings.backoff);
      attempt += 1;
      log.info({ ...details, delayMs, attempt }, "hub connection closed; reconnecting");
      await this.sleep(delayMs);
    }
    return { kind: "stopped" };
  }

  /** Sends a frame if connected and past `hello.ack`. Returns false if it was not sent. */
  send(frame: ConnectorFrameInput): boolean {
    const socket = this.socket;
    if (!this.ready || socket?.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(encodeConnectorFrame(frame));
      return true;
    } catch (error) {
      if (!(error instanceof FrameEncodeError)) throw error;
      // A sender bug or an oversize frame: log what and where, never the payload.
      this.options.log.error(
        { type: frame.type, reason: error.reason, issues: error.issues },
        "refused to send an invalid frame",
      );
      return false;
    }
  }

  /** Closes with 1000 and makes `run()` return `stopped`. */
  stop(): void {
    this.stopping = true;
    this.wakeSleep?.();
    this.socket?.close(CLOSE_CODES.normal.code, "shutdown");
  }

  private isStopping(): boolean {
    return this.stopping;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wakeSleep = () => {
        clearTimeout(timer);
        resolve();
      };
    }).finally(() => {
      this.wakeSleep = undefined;
    });
  }

  private async connectOnce(): Promise<SessionEnd> {
    const { log, dispatcher } = this.options;
    const hello = await this.options.hello();
    if (this.stopping)
      return { code: 1000, reason: "shutdown", httpStatus: undefined, stable: false };

    return new Promise<SessionEnd>((resolve) => {
      // `closeTimeout` is in ws 8.23 but not in @types/ws yet.
      const options: ClientOptions & { closeTimeout: number } = {
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          "X-Protocol-Version": String(PROTOCOL_VERSION),
        },
        handshakeTimeout: this.timings.handshakeTimeoutMs,
        closeTimeout: this.timings.closeTimeoutMs,
        // Hard memory bound; frames over FRAME_MAX_BYTES are refused below with 4413.
        maxPayload: 2 * FRAME_MAX_BYTES,
        perMessageDeflate: false,
      };
      const socket = new WebSocket(this.options.url, options);
      this.socket = socket;

      let httpStatus: number | undefined;
      let readyAt: number | undefined;
      let ackTimer: NodeJS.Timeout | undefined;

      const heartbeat = new Heartbeat({
        intervalMs: this.timings.pingIntervalMs,
        timeoutMs: this.timings.pongTimeoutMs,
        sendPing: () => {
          socket.send("ping");
        },
        onTimeout: () => {
          log.warn({ timeoutMs: this.timings.pongTimeoutMs }, "no pong from hub; reconnecting");
          socket.terminate();
        },
      });

      const protocolError = (message: string, details: object): void => {
        log.error(details, message);
        socket.close(CLOSE_CODES.protocolError.code, CLOSE_CODES.protocolError.reason);
      };

      socket.on("unexpected-response", (_request, response) => {
        httpStatus = response.statusCode;
        response.resume();
        socket.terminate();
      });

      socket.on("open", () => {
        log.info({ url: this.options.url }, "connected to hub; sending hello");
        socket.send(encodeConnectorFrame({ type: "hello", payload: hello }));
        heartbeat.start();
        ackTimer = setTimeout(() => {
          log.warn({ timeoutMs: this.timings.helloAckTimeoutMs }, "no hello.ack from hub");
          socket.close(CLOSE_CODES.normal.code, "hello_ack_timeout");
        }, this.timings.helloAckTimeoutMs);
      });

      socket.on("message", (data: RawData, isBinary: boolean) => {
        if (isBinary) {
          protocolError("binary frame from hub", {});
          return;
        }
        const result = parseHubFrame(rawToString(data));
        switch (result.kind) {
          case "pong":
            heartbeat.pong();
            return;
          case "ping":
            return;
          case "too_large":
            log.error({}, "hub frame over 1 MiB");
            socket.close(CLOSE_CODES.frameTooLarge.code, CLOSE_CODES.frameTooLarge.reason);
            return;
          case "invalid":
            protocolError("invalid hub frame", { issues: result.issues });
            return;
          case "unknown":
            log.warn({ type: result.type }, "unknown hub frame type; ignored");
            return;
          case "frame":
            if (result.frame.type === "hello.ack") {
              clearTimeout(ackTimer);
              readyAt = Date.now();
              this.ready = true;
              this.current = { state: "connected", since: readyAt };
              log.info({ config: result.frame.payload.config }, "hub accepted hello");
            }
            dispatcher.dispatch(result.frame);
            return;
        }
      });

      socket.on("error", (error) => {
        // Messages carry no headers, so the token cannot appear here.
        log.warn({ err: error.message }, "hub socket error");
      });

      socket.on("close", (code, reasonBuffer) => {
        heartbeat.stop();
        clearTimeout(ackTimer);
        if (this.ready) this.current = { state: "connecting", since: Date.now() };
        this.ready = false;
        this.socket = undefined;
        dispatcher.disconnected();
        resolve({
          code,
          reason: reasonBuffer.toString("utf8"),
          httpStatus,
          stable:
            readyAt !== undefined && Date.now() - readyAt >= this.timings.backoff.stableResetMs,
        });
      });
    });
  }
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}
