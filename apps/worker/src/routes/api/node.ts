import type { Context } from "hono";
import { Hono } from "hono";
import { nodeService, type CoreDeps } from "../../composition.js";
import type { HubClient } from "../../services/ports.js";
import type { Settings } from "../../settings.js";
import type { AppEnv } from "../../types.js";
import { requestInfo } from "./http.js";

// `/api/node` (API.md "Node"). Pause and resume take no body and answer with the new status.

export function nodeApiRoutes(deps: CoreDeps & { hub: (env: Settings) => HubClient }) {
  const node = (c: Context<AppEnv>) => nodeService(c.env, deps, deps.hub(c.env));

  return new Hono<AppEnv>()
    .get("/api/node", async (c) => c.json(await node(c).status()))
    .post("/api/node/pause", async (c) => c.json(await node(c).setPaused(true, requestInfo(c).ip)))
    .post("/api/node/resume", async (c) =>
      c.json(await node(c).setPaused(false, requestInfo(c).ip)),
    );
}
