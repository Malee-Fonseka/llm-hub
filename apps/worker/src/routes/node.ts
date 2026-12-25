import { Hono } from "hono";
import { HUB_ORIGIN, hubStub } from "../adapters/hub.js";
import { bearerToken, secretEquals, TOKEN_HASH_HEADER, tokenHash } from "../adapters/token.js";
import { checkEnv } from "../env.js";
import { AppError } from "../errors.js";
import { log } from "../log.js";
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

export const nodeRoutes = new Hono<AppEnv>().get("/node/connect", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw upgradeRequired();

  const { NODE_TOKEN } = checkEnv(c.env);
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
  const response = await hubStub(c.env).fetch(`${HUB_ORIGIN}/connect`, {
    method: "GET",
    headers,
  });
  // NodeHub logs and audits the connection (`node.connected`), with the connector's IP.
  return response;
});
