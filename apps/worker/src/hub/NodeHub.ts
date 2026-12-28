import { CLOSE_CODES } from "@llm-hub/protocol";
import { DurableObject } from "cloudflare:workers";
import { TOKEN_HASH_HEADER } from "../adapters/token.js";
import { dbFor } from "../db/client.js";
import { CONNECTOR_TAG } from "./config.js";
import { Hub } from "./hub.js";

/**
 * The hub on Cloudflare: the single Durable Object around `Hub`, which has all the logic. It uses the
 * Hibernation API; ping/pong is answered by the runtime. While it waits for its storage, the runtime holds
 * back other events (ARCHITECTURE §9).
 */
export class NodeHub extends DurableObject<Env> {
  private readonly hub: Hub<WebSocket>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.hub = new Hub<WebSocket>(
      {
        storage: ctx.storage,
        sockets: () => ctx.getWebSockets(CONNECTOR_TAG),
        accept: (socket) => {
          ctx.acceptWebSocket(socket, [CONNECTOR_TAG]);
        },
        lastPingAt: (socket) => ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? null,
        background: (work) => {
          ctx.waitUntil(work);
        },
      },
      { db: dbFor(env.DB), nodeToken: env.NODE_TOKEN },
    );
    void ctx.blockConcurrencyWhile(() => this.hub.start());
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.method === "GET" && new URL(request.url).pathname === "/connect") {
      return this.connectConnector(request);
    }
    return this.hub.fetch(request);
  }

  private async connectConnector({ headers }: Request): Promise<Response> {
    if (headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json(
        { code: "upgrade_required", message: "WebSocket upgrade expected" },
        { status: 426 },
      );
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const version = headers.get("x-protocol-version");
    if (this.hub.speaks(version)) {
      // The Worker forwards the connector's request headers (without the token).
      const ip = headers.get("cf-connecting-ip") ?? undefined;
      await this.hub.connect(server, { version, tokenHash: headers.get(TOKEN_HASH_HEADER), ip });
    } else {
      server.accept();
      server.close(CLOSE_CODES.versionUnsupported.code, CLOSE_CODES.versionUnsupported.reason);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.hub.message(ws, message);
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean): void {
    this.hub.closed(ws, code, reason, wasClean);
  }

  override webSocketError(ws: WebSocket, error: unknown): void {
    this.hub.failed(ws, error);
  }

  override alarm(): Promise<void> {
    return this.hub.alarm();
  }
}
