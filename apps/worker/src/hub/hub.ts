import {
  cancelBody,
  CLOSE_CODES,
  CONCURRENCY_MAX,
  encodeHubFrame,
  enqueueBody,
  hubState,
  opsBody,
  parseConnectorFrame,
  PROTOCOL_VERSION,
  type CloseCodeInfo,
  type ConnectorFrame,
  type HubFrameInput,
  type HubState,
  type inventoryPayload,
  type metricsPayload,
  type NodeInfo,
  type OpList,
  type OpsAccepted,
  type PauseResponse,
} from "@llm-hub/protocol";
import type { z } from "zod";
import { uuidV7IdGen } from "../adapters/id.js";
import { tokenHash } from "../adapters/token.js";
import type { Db } from "../db/client.js";
import { RateLimiter } from "../lib/rate-limiter.js";
import { errorText, log } from "../log.js";
import { AuditRepository, type AuditDetails } from "../repositories/audit.js";
import { ChatRepository } from "../repositories/chat.js";
import { UsageRepository } from "../repositories/usage.js";
import type { AuditAction } from "../services/audit-actions.js";
import type { TitleChange } from "../services/ports.js";
import { titleRequest } from "../services/title.js";
import { recordEnd, type RequestEnd } from "../services/usage.js";
import { AUDITED_CONNECTIONS_PER_MINUTE, HELLO_TIMEOUT_MS, METRICS_INTERVAL_MS } from "./config.js";
import {
  nextAlarmAt,
  splitDue,
  withDeadline,
  withoutDeadline,
  type DeadlineName,
  type Deadlines,
} from "./deadlines.js";
import { encoderFor } from "./encoders/index.js";
import { InferenceManager } from "./inference.js";
import { OpTracker } from "./ops.js";
import { SOCKET_OPEN, type HubPlatform, type HubSocket } from "./platform.js";
import { isOnline } from "./presence.js";
import { rejection, ResponseSink } from "./response-sink.js";
import { TitleSink } from "./title-sink.js";
import { UnreadLimit } from "./unread-limit.js";

/** Per-socket state, kept with the socket so it survives hibernation. */
interface Attachment {
  /** Identifies the connection, so requests sent on it fail when it closes. */
  readonly connectionId: string;
  readonly connectedAt: number;
  readonly helloAt: number | null;
  /** Of the node token it was made with; null when an older version of the hub accepted it. */
  readonly tokenHash: string | null;
  /** Whether it is in `audit_log`: then its end is written there, too. */
  readonly audited: boolean;
  /** Requests that this connector may run at once, from its `hello`. */
  readonly maxConcurrency: number;
}

/** DO storage keys (DATA_MODEL.md "Durable Object storage"). */
const KEY = {
  nodeInfo: "nodeInfo",
  inventory: "inventory",
  metrics: "metrics",
  paused: "paused",
  unload: "unload",
  deadlines: "deadlines",
} as const;

type InventoryPayload = z.infer<typeof inventoryPayload>;
/**
 * Stored from a pause until the connector confirms that all models are unloaded. `opId` is the
 * request it was sent as, absent while it could not be sent yet.
 */
interface OwedUnload {
  readonly opId?: string;
}

type StoredMetrics = z.infer<typeof metricsPayload> & { receivedAt: number };

function attachmentOf(ws: HubSocket): Attachment {
  // Set right after `accept` on every connector socket. A connection that an older version of
  // the hub accepted has fewer fields.
  return {
    connectionId: "unknown",
    connectedAt: 0,
    helloAt: null,
    tokenHash: null,
    audited: true,
    maxConcurrency: 1,
    ...(ws.deserializeAttachment() as Partial<Attachment> | null),
  };
}

/** `/ops/:opId` and `/ops/:opId/cancel`. */
const OP_PATH = /^\/ops\/([^/]{1,64})(\/cancel)?$/;

const notFound = (): Response =>
  Response.json({ code: "not_found", message: "Not found" }, { status: 404 });

/** What a close frame without a code is reported as; it cannot be sent. */
const NO_STATUS = 1005;

function closeWith(ws: HubSocket, info: Pick<CloseCodeInfo, "code" | "reason">): void {
  try {
    ws.close(info.code, info.reason);
  } catch (error) {
    // Already closing or closed: nothing left to do.
    log("debug", "hub.close_failed", { code: info.code, error: String(error) });
  }
}

export interface HubDeps {
  readonly db: Db;
  readonly nodeToken: string;
}

/** What is known about a connector when it connects. */
export interface ConnectorLogin {
  readonly version: string | null;
  /** Of the node token it used; the token itself does not get here (SECURITY §6). */
  readonly tokenHash: string | null;
  readonly ip: string | undefined;
}

/**
 * The hub: it holds the connector's connection and the state of the node (ARCHITECTURE §3,
 * CONNECTOR_PROTOCOL.md). There is exactly one, and the platform around it brings the events: `start`,
 * `fetch`, `connect`, `message`, `closed`, `failed` and `alarm`. It also answers ping/pong.
 * Requests live in memory, in `InferenceManager`: the hub has to stay awake while an answer is running.
 */
export class Hub<S extends HubSocket> {
  private readonly inference: InferenceManager;
  private readonly ops: OpTracker;
  private readonly audit: AuditRepository;
  private readonly auditedConnections = new RateLimiter();
  private readonly unreadLimit = new UnreadLimit();

  constructor(
    private readonly platform: HubPlatform<S>,
    private readonly deps: HubDeps,
  ) {
    this.audit = new AuditRepository(deps.db);
    const usage = new UsageRepository(deps.db);
    this.inference = new InferenceManager({
      send: (frame) => this.sendToConnector(frame),
      currentConnection: () => this.currentConnection(),
      concurrency: () => {
        const socket = this.currentSocket();
        return socket === undefined ? 1 : attachmentOf(socket).maxConcurrency;
      },
      now: () => Date.now(),
      schedule: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        return () => {
          clearTimeout(handle);
        };
      },
      log,
      ended: (end) => {
        this.platform.background(recordEnd(usage, end));
        this.platform.background(this.improveTitle(end));
        this.platform.background(this.unloadIfOwed(false)); // the last running request of a pause
      },
    });
    this.ops = new OpTracker({
      storage: platform.storage,
      send: (frame) => this.sendToConnector(frame),
      currentConnection: () => this.currentConnection(),
      planCleanup: async (at) => {
        const planned = (await this.deadlines()).opCleanup;
        if (planned === undefined || at < planned) await this.setDeadline("opCleanup", at);
      },
      now: () => Date.now(),
      newId: () => uuidV7IdGen.newId(),
      log,
    });
  }

  /**
   * To be finished before the first event. Connections can outlive a change of the node token. The hub
   * starts again with the new secret, and then closes those that were made with another one (SECURITY §6).
   */
  async start(): Promise<void> {
    const sockets = this.platform.sockets();
    if (sockets.length === 0) return;
    const current = await tokenHash(this.deps.nodeToken);
    for (const ws of sockets) {
      const { connectionId, tokenHash: used } = attachmentOf(ws);
      if (used === current) continue;
      log("warn", "node.token_outdated", { connectionId, known: used !== null });
      // An unknown one connects again, and then the token is checked.
      closeWith(ws, used === null ? CLOSE_CODES.normal : CLOSE_CODES.unauthorized);
    }
  }

  /** The internal calls of the app (PROTO §9), except `/connect`: each platform upgrades in its own way. */
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/enqueue") return this.enqueue(request);
    if (request.method === "POST" && pathname === "/cancel") return this.cancel(request);
    if (request.method === "POST" && pathname === "/pause")
      return Response.json(await this.pause());
    if (request.method === "POST" && pathname === "/resume") {
      return Response.json(await this.resume());
    }
    if (request.method === "GET" && pathname === "/state") return Response.json(await this.state());
    if (pathname === "/ops" || pathname.startsWith("/ops/")) {
      return this.modelOps(request, pathname);
    }
    return notFound();
  }

  // ── Connection ───────────────────────────────────────────────────────────────────────────────

  /** False: refuse it. A close code needs an open socket, so accept it and close it at once. */
  speaks(version: string | null): boolean {
    if (version === String(PROTOCOL_VERSION)) return true;
    log("warn", "node.version_unsupported", { version: version?.slice(0, 16) ?? null });
    return false;
  }

  /** A connector with the right token and version. It replaces the one that was there. */
  async connect(socket: S, login: ConnectorLogin): Promise<void> {
    const { version, ip } = login;
    for (const old of this.platform.sockets()) {
      const previous = attachmentOf(old);
      closeWith(old, CLOSE_CODES.replaced);
      log("info", "node.replaced", { connectedAt: previous.connectedAt });
      if (previous.audited) {
        this.auditEvent("node.replaced", { connectionId: previous.connectionId }, ip);
      }
      this.inference.connectionClosed(previous.connectionId, true);
      await this.ops.connectionClosed(previous.connectionId);
    }

    const now = Date.now();
    const connectionId = crypto.randomUUID();
    const audited = this.auditedConnections.check("", AUDITED_CONNECTIONS_PER_MINUTE, now).ok;
    if (audited) this.auditedConnections.record("", now);
    this.platform.accept(socket);
    socket.serializeAttachment({
      connectionId,
      connectedAt: now,
      helloAt: null,
      tokenHash: login.tokenHash,
      audited,
      maxConcurrency: 1, // until its hello
    } satisfies Attachment);
    log("info", "node.connected", { connectionId, audited });
    if (audited) this.auditEvent("node.connected", { connectionId, protocolVersion: version }, ip);
    await this.setDeadline("hello", now + HELLO_TIMEOUT_MS);
  }

  /** A frame from a connector; anything that is not text breaks the protocol. */
  async message(ws: S, message: unknown): Promise<void> {
    if (ws.readyState !== SOCKET_OPEN) return; // replaced or closing
    if (typeof message !== "string") {
      log("warn", "hub.frame_rejected", { reason: "binary" });
      closeWith(ws, CLOSE_CODES.protocolError);
      return;
    }
    const result = parseConnectorFrame(message);
    switch (result.kind) {
      case "ping":
      case "pong":
        return; // the platform answers `ping`
      case "too_large":
        log("warn", "hub.frame_rejected", { reason: "too_large" });
        closeWith(ws, CLOSE_CODES.frameTooLarge);
        return;
      case "invalid":
        // Paths only: messages could echo payload values.
        log("warn", "hub.frame_rejected", {
          reason: "invalid",
          paths: result.issues
            .slice(0, 5)
            .map((i) => i.path)
            .join(","),
        });
        closeWith(ws, CLOSE_CODES.protocolError);
        return;
      case "unknown":
        log("info", "hub.frame_unknown", { type: result.type });
        return;
      case "frame":
        await this.onFrame(ws, result.frame);
        return;
    }
  }

  private async onFrame(ws: S, frame: ConnectorFrame): Promise<void> {
    const attachment = attachmentOf(ws);
    if (frame.type === "hello") {
      if (attachment.helloAt !== null) {
        log("warn", "hub.frame_rejected", { reason: "duplicate_hello" });
        closeWith(ws, CLOSE_CODES.protocolError);
        return;
      }
      await this.onHello(ws, attachment, frame.payload);
      return;
    }
    if (attachment.helloAt === null) {
      log("warn", "hub.frame_rejected", { reason: "hello_required", type: frame.type });
      closeWith(ws, CLOSE_CODES.protocolError);
      return;
    }
    switch (frame.type) {
      case "node.inventory":
        await this.platform.storage.put(KEY.inventory, frame.payload satisfies InventoryPayload);
        return;
      case "node.metrics":
        await this.platform.storage.put(KEY.metrics, {
          ...frame.payload,
          receivedAt: Date.now(),
        } satisfies StoredMetrics);
        return;
      case "inference.delta":
      case "inference.done":
      case "inference.error":
        this.inference.onConnectorFrame(frame);
        return;
      case "op.progress":
        await this.ops.onProgress(frame.id, frame.payload);
        return;
      case "op.result":
        if (!(await this.onUnloadResult(frame))) await this.ops.onResult(frame.id, frame.payload);
        return;
    }
  }

  private async onHello(
    ws: S,
    attachment: Attachment,
    hello: Extract<ConnectorFrame, { type: "hello" }>["payload"],
  ): Promise<void> {
    const now = Date.now();
    const maxConcurrency = Math.min(hello.maxConcurrency ?? 1, CONCURRENCY_MAX);
    const nodeInfo: NodeInfo = {
      ...hello,
      maxConcurrency,
      protocolVersion: PROTOCOL_VERSION,
      connectedAt: attachment.connectedAt,
    };
    await this.platform.storage.put(KEY.nodeInfo, nodeInfo);
    ws.serializeAttachment({ ...attachment, helloAt: now, maxConcurrency } satisfies Attachment);
    const config = { metricsIntervalMs: METRICS_INTERVAL_MS, maxConcurrency };
    ws.send(encodeHubFrame({ type: "hello.ack", payload: { hubTime: now, config } }));
    await this.clearDeadline("hello");
    this.inference.connectorReady();
    await this.ops.connectionReady(attachment.connectionId);
    await this.unloadIfOwed(true); // an answer to the old connection is lost
    log("info", "node.hello", {
      nodeId: hello.nodeId,
      connectorVersion: hello.connectorVersion,
      engineVersion: hello.engine.version,
      maxConcurrency,
    });
  }

  closed(ws: S, code: number, reason: string, wasClean: boolean): void {
    // Cloudflare does not answer a close by itself here. Without the answer the connector waits for
    // its close timeout, so a container being stopped was killed instead (found in 4.2).
    if (wasClean) closeWith(ws, { code: code === NO_STATUS ? 1000 : code, reason });
    const attachment = attachmentOf(ws);
    const details = {
      connectionId: attachment.connectionId,
      code,
      wasClean,
      hadHello: attachment.helloAt !== null,
    };
    log("info", "node.disconnected", details);
    if (attachment.audited) this.auditEvent("node.disconnected", details);
    this.inference.connectionClosed(attachment.connectionId, this.newerSocketExists(ws));
    this.platform.background(this.ops.connectionClosed(attachment.connectionId));
  }

  /** The connection broke. */
  failed(ws: S, error: unknown): void {
    const attachment = attachmentOf(ws);
    log("warn", "node.socket_error", {
      error: errorText(error, 200),
      hadHello: attachment.helloAt !== null,
    });
    this.inference.connectionClosed(attachment.connectionId, this.newerSocketExists(ws));
    this.platform.background(this.ops.connectionClosed(attachment.connectionId));
  }

  /**
   * Writes an `audit_log` row without delaying the socket: a failed write (D1 down, local
   * database not migrated) is logged and never affects the connection.
   */
  private auditEvent(action: AuditAction, details: AuditDetails, ip?: string): void {
    const write = this.audit
      .write({ id: uuidV7IdGen.newId(), at: Date.now(), action, details, ip })
      .catch((error: unknown) => {
        log("error", "audit.write_failed", {
          action,
          error: errorText(error, 200),
        });
      });
    this.platform.background(write);
  }

  /** Another open connector socket exists (this one was replaced). */
  private newerSocketExists(ws: S): boolean {
    return this.platform
      .sockets()
      .some((other) => other !== ws && other.readyState === SOCKET_OPEN);
  }

  // ── Inference ────────────────────────────────────────────────────────────────────────────────

  /** `POST /enqueue` (PROTO §9): a JSON rejection, or the client response in `output` format. */
  private async enqueue(request: Request): Promise<Response> {
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return rejection(400, { code: "PROTOCOL_ERROR", message: "body is not JSON", logged: false });
    }
    const parsed = enqueueBody.safeParse(json);
    if (!parsed.success) {
      const paths = parsed.error.issues.slice(0, 5).map((i) => i.path.join("."));
      return rejection(400, {
        code: "PROTOCOL_ERROR",
        message: `invalid enqueue body: ${paths.join(", ")}`,
        logged: false,
      });
    }
    const body = parsed.data;
    const admission = this.inference.admit(body, { paused: await this.isPaused() });
    if (!admission.ok) return rejection(admission.status, admission.rejection);

    const cancelled = () => {
      this.inference.clientCancelled(body.requestId);
    };
    const encoder = encoderFor(body.output, { requestId: body.requestId, now: Date.now() });
    const sink = new ResponseSink(encoder, cancelled, body.record !== undefined, this.unreadLimit);
    // A disconnect before the response starts. The Worker also calls `/cancel`, because Cloudflare
    // does not promise that the client's signal reaches a Durable Object.
    request.signal.addEventListener("abort", cancelled);
    this.inference.accept(body, sink);
    return sink.response;
  }

  private async isPaused(): Promise<boolean> {
    return (await this.platform.storage.get<boolean>(KEY.paused)) ?? false;
  }

  /** Asks the model for a chat's title after its first answer (D8). Never throws. */
  private async improveTitle(end: RequestEnd): Promise<void> {
    const body = titleRequest(end, uuidV7IdGen.newId(), Date.now());
    const chat = end.body.record?.chat;
    if (body === undefined || chat?.title === undefined) return;
    const { conversationId, title: from } = chat;
    try {
      // Offline, paused or a full queue: the chat keeps the title it has.
      if (!this.inference.admit(body, { paused: await this.isPaused() }).ok) return;
      const sink = new TitleSink((to) => {
        this.platform.background(this.retitle(conversationId, { from, to }));
      });
      this.inference.accept(body, sink);
    } catch (error) {
      log("warn", "hub.title_failed", { requestId: body.requestId, error: errorText(error) });
    }
  }

  private async retitle(conversationId: string, change: TitleChange): Promise<void> {
    try {
      await new ChatRepository(this.deps.db).retitle(conversationId, change);
    } catch (error) {
      log("warn", "hub.title_failed", { conversationId, error: errorText(error) });
    }
  }

  /** `POST /cancel` (PROTO §9): the client went away before its response started. */
  private async cancel(request: Request): Promise<Response> {
    const parsed = cancelBody.safeParse(await request.json().catch(() => undefined));
    if (!parsed.success) {
      const message = "invalid cancel body";
      return rejection(400, { code: "PROTOCOL_ERROR", message, logged: false });
    }
    this.inference.clientCancelled(parsed.data.requestId);
    return new Response(null, { status: 204 });
  }

  // ── Model operations ─────────────────────────────────────────────────────────────────────────

  /** `/ops` (PROTO §9): start, list, look up and cancel. */
  private async modelOps(request: Request, pathname: string): Promise<Response> {
    const { method } = request;
    if (pathname === "/ops") {
      if (method === "GET") {
        return Response.json({ items: await this.ops.list() } satisfies OpList);
      }
      return method === "POST" ? this.startOp(request) : notFound();
    }
    const [, opId, cancel] = OP_PATH.exec(pathname) ?? [];
    if (opId === undefined) return notFound();
    if (cancel !== undefined) {
      if (method !== "POST" || !(await this.ops.cancel(opId))) return notFound();
      return new Response(null, { status: 204 });
    }
    const op = method === "GET" ? await this.ops.get(opId) : undefined;
    return op === undefined ? notFound() : Response.json(op);
  }

  private async startOp(request: Request): Promise<Response> {
    const parsed = opsBody.safeParse(await request.json().catch(() => undefined));
    if (!parsed.success) {
      const message = "invalid ops body";
      return rejection(400, { code: "PROTOCOL_ERROR", message, logged: false });
    }
    const paused = (await this.platform.storage.get<boolean>(KEY.paused)) ?? false;
    const started = await this.ops.start(parsed.data, { paused });
    if (!started.ok) return rejection(503, started.rejection);
    return Response.json({ opId: started.opId } satisfies OpsAccepted);
  }

  // ── Pause ────────────────────────────────────────────────────────────────────────────────────

  /**
   * `POST /pause` (PROTO §9). Waiting requests fail, running ones finish, then the connector is
   * asked to unload all models. Pausing again asks again if that has not been confirmed.
   */
  private async pause(): Promise<PauseResponse> {
    const changed = (await this.platform.storage.get<boolean>(KEY.paused)) !== true;
    if (changed) {
      await this.platform.storage.put({
        [KEY.paused]: true,
        [KEY.unload]: {} satisfies OwedUnload,
      });
      log("info", "node.paused", { ...this.inference.stats });
    }
    this.inference.paused();
    await this.unloadIfOwed(true);
    return { paused: true, changed };
  }

  /** `POST /resume`. An unload that was not sent yet is dropped. */
  private async resume(): Promise<PauseResponse> {
    const changed = (await this.platform.storage.get<boolean>(KEY.paused)) === true;
    if (changed) {
      await this.platform.storage.delete([KEY.paused, KEY.unload]);
      log("info", "node.resumed", {});
    }
    return { paused: false, changed };
  }

  /**
   * Sends `model.unload_all` if a pause still owes it and nothing is running. `again` also repeats
   * one that was sent but not confirmed.
   */
  private async unloadIfOwed(again: boolean): Promise<void> {
    const owed = await this.platform.storage.get<OwedUnload>(KEY.unload);
    if (owed === undefined || this.inference.stats.inFlight > 0) return;
    if (owed.opId !== undefined && !again) return;
    const opId = uuidV7IdGen.newId();
    if (!this.sendToConnector({ type: "model.unload_all", id: opId, payload: {} })) return;
    await this.platform.storage.put(KEY.unload, { opId } satisfies OwedUnload);
    log("info", "node.unload_sent", { opId });
  }

  /** Only the answer to the newest request counts. False when the frame is about something else. */
  private async onUnloadResult({
    id,
    payload,
  }: Extract<ConnectorFrame, { type: "op.result" }>): Promise<boolean> {
    const owed = await this.platform.storage.get<OwedUnload>(KEY.unload);
    if (owed?.opId !== id) return false;
    if (payload.ok) {
      await this.platform.storage.delete(KEY.unload);
      log("info", "node.unloaded", { opId: id });
      return true;
    }
    log("warn", "node.unload_failed", { opId: id, error: payload.message.slice(0, 200) });
    return true;
  }

  private sendToConnector(frame: HubFrameInput): boolean {
    const socket = this.currentSocket();
    if (socket === undefined || attachmentOf(socket).helloAt === null) return false;
    try {
      socket.send(encodeHubFrame(frame));
      return true;
    } catch (error) {
      log("warn", "hub.send_failed", { type: frame.type, error: String(error).slice(0, 200) });
      return false;
    }
  }

  /** The id of the open, hello'd and present connection; undefined means offline. */
  private currentConnection(): string | undefined {
    const socket = this.currentSocket();
    if (socket === undefined) return undefined;
    const attachment = attachmentOf(socket);
    const online = isOnline({
      socketOpen: true,
      helloAt: attachment.helloAt,
      connectedAt: attachment.connectedAt,
      lastPongAt: this.platform.lastPingAt(socket),
      now: Date.now(),
    });
    return online ? attachment.connectionId : undefined;
  }

  // ── Alarm and deadlines ──────────────────────────────────────────────────────────────────────

  /** The time given to `setAlarm` has come. */
  async alarm(): Promise<void> {
    const { due, rest } = splitDue(await this.deadlines(), Date.now());
    await this.platform.storage.put(KEY.deadlines, rest);
    // Before the handlers: one that waits for D1 lets other events in, which may set a deadline.
    await this.scheduleAlarm(rest);
    for (const name of due) await this.deadlineHandlers[name]();
  }

  private readonly deadlineHandlers: Readonly<Record<DeadlineName, () => void | Promise<void>>> = {
    hello: () => {
      this.helloTimedOut();
    },
    opCleanup: () => this.ops.cleanup(),
  };

  /** The deadline is reset on every connect, so it is due only for the newest socket. */
  private helloTimedOut(): void {
    for (const ws of this.platform.sockets()) {
      if (attachmentOf(ws).helloAt === null) {
        log("warn", "node.hello_timeout", {});
        closeWith(ws, CLOSE_CODES.helloTimeout);
      }
    }
  }

  private async deadlines(): Promise<Deadlines> {
    return (await this.platform.storage.get<Deadlines>(KEY.deadlines)) ?? {};
  }

  private async setDeadline(name: DeadlineName, at: number): Promise<void> {
    const next = withDeadline(await this.deadlines(), name, at);
    await this.platform.storage.put(KEY.deadlines, next);
    await this.scheduleAlarm(next);
  }

  private async clearDeadline(name: DeadlineName): Promise<void> {
    const next = withoutDeadline(await this.deadlines(), name);
    await this.platform.storage.put(KEY.deadlines, next);
    await this.scheduleAlarm(next);
  }

  private async scheduleAlarm(deadlines: Deadlines): Promise<void> {
    const at = nextAlarmAt(deadlines);
    if (at === undefined) await this.platform.storage.deleteAlarm();
    else await this.platform.storage.setAlarm(at);
  }

  // ── State ────────────────────────────────────────────────────────────────────────────────────

  /** The open connector socket, if any (a replaced one may still be closing). */
  private currentSocket(): S | undefined {
    return this.platform.sockets().find((ws) => ws.readyState === SOCKET_OPEN);
  }

  private async state(): Promise<HubState> {
    const stored = await this.platform.storage.get([
      KEY.nodeInfo,
      KEY.inventory,
      KEY.metrics,
      KEY.paused,
      KEY.unload,
    ]);
    const online = this.currentConnection() !== undefined;
    // Stored values were validated when they arrived; parsing again keeps the response exact.
    return hubState.parse({
      online,
      paused: stored.get(KEY.paused) ?? false,
      nodeInfo: stored.get(KEY.nodeInfo) ?? null,
      metrics: stored.get(KEY.metrics) ?? null,
      inventory: stored.get(KEY.inventory) ?? null,
      queue: this.inference.stats,
      unloadPending: stored.has(KEY.unload),
    });
  }
}
