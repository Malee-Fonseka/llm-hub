import { Hono } from "hono";
import { bearerToken, secretEquals, TOKEN_HASH_HEADER, tokenHash } from "../adapters/token.js";
import { AppError } from "../errors.js";
import { log } from "../log.js";
import type { Settings } from "../settings.js";
import type { AppEnv } from "../types.js";

// `GET /node/connect` (API.md §3). The HTTPS check runs before this, in middleware. Order here:
// 426 without a WebSocket upgrade, then 401 for a bad token, then the hub accepts the socket.

const upgradeRequired = (): AppError =>
  new AppError({
    code: "upgrade_required",
    httpStatus: 426,
    message: "This endpoint needs a WebSocket upgrade",
  });

const unauthorized = (): AppError =>
  new AppError({ code: "unauthorized", httpStatus: 401, message: "Invalid node token" });

/** A connector whose token was right. */
export interface ConnectorUpgrade {
  /** Of its request, without the token but with `TOKEN_HASH_HEADER`. */
  readonly headers: Headers;
  readonly ip: string | undefined;
}

/** Lets the hub accept the socket, and answers the connector. */
export type OpenConnector = (env: Settings, upgrade: ConnectorUpgrade) => Promise<Response>;

export const nodeRoutes = (openConnector: OpenConnector) =>
  new Hono<AppEnv>().get("/node/connect", async (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw upgradeRequired();

    const { NODE_TOKEN } = c.env;
    const token = bearerToken(c.req.header("authorization"));
    if (token === undefined || !(await secretEquals(token, NODE_TOKEN))) {
      log("warn", "node.auth_failed", {
        requestId: c.get("requestId"),
        reason: token === undefined ? "missing_or_malformed" : "mismatch",
      });
      throw unauthorized();
    }

    // The token stays in the Worker: the hub gets the upgrade without it.
    const headers = new Headers(c.req.raw.headers);
    headers.delete("authorization");
    headers.set(TOKEN_HASH_HEADER, await tokenHash(token));
    // The hub logs and audits the connection (`node.connected`), with the connector's IP.
    return openConnector(c.env, { headers, ip: c.get("visit").ip });
  });
