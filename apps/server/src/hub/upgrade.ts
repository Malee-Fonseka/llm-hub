import { ServerResponse, type IncomingMessage, type Server } from "node:http";
import { Socket } from "node:net";
import { TOKEN_HASH_HEADER } from "@llm-hub/worker/adapters/token";
import { errorText, log } from "@llm-hub/worker/log";
import type { ConnectorUpgrade, OpenConnector } from "@llm-hub/worker/routes/node";
import type { Settings } from "@llm-hub/worker/settings";
import { WebSocketServer } from "ws";
import { SOCKET_MAX_BYTES, type NodeHub } from "./node-hub.js";

/**
 * For `shouldUpgradeCallback` of the HTTP server. Other requests with an `Upgrade` header are answered as if
 * it was not there: some clients offer HTTP/2 that way.
 */
export const isConnectorUpgrade = ({ method, url, headers }: IncomingMessage): boolean =>
  method === "GET" &&
  url?.split("?")[0] === "/node/connect" &&
  headers.upgrade?.toLowerCase() === "websocket";

export interface UpgradeDeps {
  readonly settings: Settings;
  /** The app that was built with `openConnector`. */
  readonly app: (request: Request, env: Settings) => Response | Promise<Response>;
  readonly toRequest: (incoming: IncomingMessage) => Request;
}

/**
 * The way of a connector into the hub. The app checks it like any other request, and answers what it refuses.
 * Node has no `Response` for a WebSocket, so the app only notes here that the connector may come in.
 */
export class ConnectorUpgrades {
  /** By the settings object of the request, which is made new for each one. */
  private readonly allowed = new WeakMap<Settings, ConnectorUpgrade>();
  private readonly sockets = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    maxPayload: SOCKET_MAX_BYTES,
  });

  constructor(private readonly hub: NodeHub) {}

  readonly openConnector: OpenConnector = (env, upgrade) => {
    this.allowed.set(env, upgrade);
    return Promise.resolve(new Response(null, { status: 204 }));
  };

  listen(server: Server, deps: UpgradeDeps): void {
    server.on("upgrade", (incoming, socket, head) => {
      if (!(socket instanceof Socket)) throw new TypeError("not a network connection"); // for the types
      socket.on("error", () => socket.destroy());
      this.upgrade(incoming, socket, head, deps).catch((error: unknown) => {
        log("error", "node.upgrade_failed", { error: errorText(error) });
        socket.destroy();
      });
    });
  }

  private async upgrade(
    incoming: IncomingMessage,
    socket: Socket,
    head: Buffer,
    { settings, app, toRequest }: UpgradeDeps,
  ): Promise<void> {
    const env = { ...settings };
    const answer = await app(toRequest(incoming), env);
    const upgrade = this.allowed.get(env);
    if (upgrade === undefined) {
      await refuse(incoming, socket, answer);
      return;
    }
    const { headers, ip } = upgrade;
    this.sockets.handleUpgrade(incoming, socket, head, (ws) => {
      this.hub.accept(ws, {
        version: headers.get("x-protocol-version"),
        tokenHash: headers.get(TOKEN_HASH_HEADER),
        ip,
      });
    });
  }
}

/** Sends the app's answer over a connection that Node has already given out of its hands. */
async function refuse(incoming: IncomingMessage, socket: Socket, answer: Response): Promise<void> {
  const body = Buffer.from(await answer.arrayBuffer());
  const response = new ServerResponse(incoming);
  response.shouldKeepAlive = false;
  response.assignSocket(socket);
  response.setHeaders(answer.headers);
  response.writeHead(answer.status, { "content-length": body.length });
  response.end(body, () => socket.end());
}
