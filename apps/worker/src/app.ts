import type { Hono } from "hono";
import { systemClock } from "./adapters/clock.js";
import { cloudflareVisit } from "./adapters/cloudflare-visit.js";
import { webCrypto } from "./adapters/crypto.js";
import { DurableHubClient } from "./adapters/hub-client.js";
import { HUB_ORIGIN, hubStub } from "./adapters/hub.js";
import { uuidV7IdGen } from "./adapters/id.js";
import { buildApp, type AppDeps } from "./build-app.js";
import { checkEnv } from "./env.js";
import type { AppEnv } from "./types.js";

const cloudflare: AppDeps = {
  ids: uuidV7IdGen,
  clock: systemClock,
  crypto: webCrypto,
  checkEnv,
  hub: (env) => new DurableHubClient(checkEnv(env)),
  // The headers still have the connector's address, from Cloudflare.
  openConnector: (env, { headers }) =>
    hubStub(checkEnv(env)).fetch(`${HUB_ORIGIN}/connect`, { method: "GET", headers }),
  visit: cloudflareVisit,
};

/** The app on Cloudflare. */
export const createApp = (overrides: Partial<AppDeps> = {}): Hono<AppEnv> =>
  buildApp({ ...cloudflare, ...overrides });
