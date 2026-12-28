import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { systemClock } from "@llm-hub/worker/adapters/clock";
import { webCrypto } from "@llm-hub/worker/adapters/crypto";
import { HttpHubClient } from "@llm-hub/worker/adapters/http-hub-client";
import { uuidV7IdGen } from "@llm-hub/worker/adapters/id";
import { buildApp } from "@llm-hub/worker/build-app";
import type { Settings } from "@llm-hub/worker/settings";
import type { Visit } from "@llm-hub/worker/types";
import { NodeHub } from "../src/hub/node-hub.js";
import { ConnectorUpgrades, isConnectorUpgrade } from "../src/hub/upgrade.js";

// The app and the hub behind a small HTTP server, for connectors only. The real server comes with task 13.5.

export const MIGRATIONS = fileURLToPath(new URL("../../worker/migrations", import.meta.url).href);

export const context = () => ({
  waitUntil: (work: Promise<unknown>) => {
    work.catch((error: unknown) => {
      console.error(JSON.stringify({ msg: "test.wait_until", error: String(error) }));
    });
  },
  passThroughOnException: () => undefined,
  props: {},
});

export async function startSite(
  sqlite: DatabaseSync,
  settings: Settings,
  { origin, visit }: { origin: string; visit: (request: Request) => Visit },
) {
  const hub = new NodeHub(sqlite, settings.NODE_TOKEN);
  const upgrades = new ConnectorUpgrades(hub);
  const app = buildApp({
    ids: uuidV7IdGen,
    clock: systemClock,
    crypto: webCrypto,
    checkEnv: () => undefined,
    hub: () => new HttpHubClient(() => hub),
    openConnector: upgrades.openConnector,
    visit,
  });
  const server = createServer({ shouldUpgradeCallback: isConnectorUpgrade }, (_request, answer) => {
    answer.end("plain http");
  });
  upgrades.listen(server, {
    settings,
    app: (request, env) => app.fetch(request, env, context()),
    toRequest: ({ url = "/", headers }) =>
      new Request(origin + url, { headers: headers as Record<string, string> }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    hub,
    port,
    fetch: async (request: Request) => app.fetch(request, settings, context()),
    /** Leaves the database open. */
    stop: async () => {
      const closed = new Promise((resolve) => server.close(resolve));
      await hub.stop();
      server.closeAllConnections();
      await closed;
    },
  };
}
