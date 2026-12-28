import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { getRequestListener, RequestError } from "@hono/node-server";
import { systemClock } from "@llm-hub/worker/adapters/clock";
import { webCrypto } from "@llm-hub/worker/adapters/crypto";
import { HttpHubClient } from "@llm-hub/worker/adapters/http-hub-client";
import { uuidV7IdGen } from "@llm-hub/worker/adapters/id";
import { buildApp } from "@llm-hub/worker/build-app";
import { cleanUp } from "@llm-hub/worker/cleanup";
import { errorText, log } from "@llm-hub/worker/log";
import type { Settings } from "@llm-hub/worker/settings";
import type { Visit } from "@llm-hub/worker/types";
import { Daily } from "./daily.js";
import { lockDatabase } from "./db/lock.js";
import { openDatabase } from "./db/open.js";
import { sqlDatabase } from "./db/sqlite-d1.js";
import { NodeHub } from "./hub/node-hub.js";
import { ConnectorUpgrades, isConnectorUpgrade } from "./hub/upgrade.js";
import { isAppPath, type Pages } from "./pages.js";
import type { ServerSettings } from "./settings.js";
import { visitOf } from "./visit.js";

/**
 * Longer than a proxy keeps a connection that it does not use (Caddy: 2 minutes). Otherwise the proxy could send
 * a request just when this side closes, and the visitor would get an error.
 */
const KEEP_ALIVE_MS = 150_000;
/** How long clients have to read the end of their answers at a stop. With the hub's 2 s, Docker's 10 s are enough. */
const CLIENTS_WAIT_MS = 3_000;

export interface ServerOptions {
  readonly settings: ServerSettings;
  readonly pages: Pages;
  /** The folder with the `.sql` files. */
  readonly migrations: string;
}

/** What `waitUntil` was given: work that goes on after the answer. */
class Background {
  private readonly works = new Set<Promise<unknown>>();

  add(work: Promise<unknown>): void {
    const settled = work
      .catch((error: unknown) => {
        log("error", "background.failed", { error: errorText(error) });
      })
      .finally(() => this.works.delete(settled));
    this.works.add(settled);
  }
  async done(): Promise<void> {
    while (this.works.size > 0) await Promise.all(this.works);
  }
}

/** llm-hub in one Node process (ADR-017): web app, API and hub. */
export class LlmHubServer {
  readonly hub: NodeHub;
  readonly env: Settings;
  private readonly background = new Background();
  private readonly daily: Daily;
  private readonly visits = new WeakMap<Request, Visit>();
  private readonly app;
  private readonly http;
  private stopped: Promise<void> | undefined;

  private constructor(
    private readonly settings: ServerSettings,
    private readonly pages: Pages,
    readonly sqlite: DatabaseSync,
    private readonly unlock: () => void,
  ) {
    const { NODE_TOKEN, TOTP_ENC_KEY, API_KEY_PEPPER } = settings;
    this.env = { DB: sqlDatabase(sqlite), NODE_TOKEN, TOTP_ENC_KEY, API_KEY_PEPPER };
    this.hub = new NodeHub(sqlite, NODE_TOKEN);
    const upgrades = new ConnectorUpgrades(this.hub);
    this.app = buildApp({
      ids: uuidV7IdGen,
      clock: systemClock,
      crypto: webCrypto,
      checkEnv: () => undefined, // checked at the start
      hub: () => new HttpHubClient(() => this.hub),
      openConnector: upgrades.openConnector,
      visit: (request) => {
        const visit = this.visits.get(request);
        if (visit === undefined) throw new Error("a request without its visit");
        return visit;
      },
    });
    const listener = getRequestListener(
      (request, { incoming }) => this.answer(request, incoming as IncomingMessage), // no HTTP/2 here
      { overrideGlobalObjects: false, errorHandler: failed },
    );
    this.http = createServer(
      { keepAliveTimeout: KEEP_ALIVE_MS, shouldUpgradeCallback: isConnectorUpgrade },
      (incoming, outgoing) => {
        // A connection stays open after its answer. At a stop, this closes it, but only when all has been sent:
        // `closeIdleConnections` would throw away what a slow client has not read yet.
        outgoing.once("close", () => {
          if (this.stopped !== undefined) incoming.socket.end();
          // An answer can come before all of a large body. `@hono/node-server` then throws the rest away, up to a limit,
          // because the proxy sends other visitors' requests on the same connection. But the stream that the app has read
          // from would pause it each time, until the connection is cut with the next request on it.
          incoming.removeAllListeners("data");
        });
        void listener(incoming, outgoing);
      },
    );
    upgrades.listen(this.http, {
      settings: this.env,
      app: (request, env) => this.askApp(request, env),
      toRequest: (incoming) => this.connectorRequest(incoming),
    });
    this.daily = new Daily(() => cleanUp(this.env, { clock: systemClock }));
  }

  /** Waits for another server on the same database to end. Resolves when visitors can come. */
  static async start({ settings, pages, migrations }: ServerOptions): Promise<LlmHubServer> {
    const lock = lockDatabase(settings.DATABASE_FILE);
    let server: LlmHubServer | undefined;
    try {
      const sqlite = openDatabase({ file: settings.DATABASE_FILE, migrations });
      server = new LlmHubServer(settings, pages, sqlite, () => {
        lock.release();
      });
      await server.listen();
      return server;
    } catch (error) {
      if (server === undefined) lock.release();
      else await server.stop();
      throw error;
    }
  }

  private async listen(): Promise<void> {
    const { HOST, PORT, PUBLIC_URL } = this.settings;
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(PORT, HOST, () => {
        this.http.off("error", reject);
        resolve();
      });
    });
    log("info", "server.started", { publicUrl: PUBLIC_URL, host: HOST, port: this.port });
  }

  get port(): number {
    return (this.http.address() as AddressInfo).port; // it listens on a port, not on a pipe
  }

  private answer(request: Request, incoming: IncomingMessage): Response | Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!isAppPath(pathname)) {
      return this.pages.answer(request.method, pathname, request.headers.get("if-none-match"));
    }
    return this.ask(request, visitOf(this.settings.PUBLIC_URL, incoming));
  }

  /** The app's answer to somebody of whom this is known. */
  ask(request: Request, visit: Visit): Promise<Response> {
    this.visits.set(request, visit);
    return this.askApp(request, this.env);
  }

  private async askApp(request: Request, env: Settings): Promise<Response> {
    return this.app.fetch(request, env, {
      waitUntil: (work: Promise<unknown>) => {
        this.background.add(work);
      },
      passThroughOnException: () => undefined,
      props: {},
    });
  }

  private connectorRequest(incoming: IncomingMessage): Request {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(name, value.toString());
    }
    const request = new Request(`${this.settings.PUBLIC_URL}/node/connect`, { headers });
    this.visits.set(request, visitOf(this.settings.PUBLIC_URL, incoming));
    return request;
  }

  /** Ends everything in order; the database is the last. Running answers end with an error. */
  stop(): Promise<void> {
    this.stopped ??= this.end();
    return this.stopped;
  }

  private async end(): Promise<void> {
    log("info", "server.stopping");
    const closed = new Promise((resolve) => this.http.close(resolve));
    await this.hub.stop();
    const cut = setTimeout(() => {
      this.http.closeAllConnections();
    }, CLIENTS_WAIT_MS);
    await closed;
    clearTimeout(cut);
    await this.daily.stop();
    await this.background.done();
    await this.hub.stop(); // what the last requests left in it
    this.sqlite.close();
    this.unlock();
    log("info", "server.stopped");
  }
}

/** Only for errors outside the app, which answers its own. */
function failed(error: unknown): Response {
  if (error instanceof RequestError) return new Response(null, { status: 400 });
  log("error", "server.request_failed", { error: errorText(error) });
  return new Response(null, { status: 500 });
}
