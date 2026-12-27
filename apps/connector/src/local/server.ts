import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Charts, ChartDays } from "../history/charts.js";
import type { Logger } from "../log.js";
import { refusal } from "./guard.js";
import type { LiveFeed } from "./live.js";
import type { Page } from "./page.js";

export const MAX_WATCHERS = 8;
export const MAX_CONNECTIONS = 32;
/** A viewer that has not taken this much is dropped: it would fill the memory of the PC. */
export const MAX_UNREAD_BYTES = 256 * 1024;
export const CHARTS_KEPT_MS = 60_000;

/** SECURITY §8 without the header that forces https, which this server does not have. */
export const LOCAL_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

export interface LocalServerDeps {
  readonly port: number;
  readonly address: string;
  readonly live: LiveFeed;
  /** Undefined when no history can be read. */
  readonly charts: (days: ChartDays, offsetMin: number) => Charts | undefined;
  readonly page: Page;
  readonly log: Logger;
  readonly now?: () => number;
}

export interface LocalServer {
  /** The port once it listens; undefined when it could not be opened. */
  readonly listening: Promise<number | undefined>;
  close(): void;
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function fail(response: ServerResponse, status: number, code: string, message: string): void {
  json(response, status, { error: { code, message } });
}

const DAYS: ReadonlyMap<string | null, ChartDays> = new Map([
  ["1", 1],
  ["7", 7],
  ["30", 30],
]);
/** The furthest time zones are 12 hours behind and 14 ahead of UTC. */
const isOffset = (minutes: number) => Number.isInteger(minutes) && Math.abs(minutes) <= 14 * 60;

/** The read-only server for the page on this PC (API.md §5, SECURITY §12). */
export function startLocalServer(deps: LocalServerDeps): LocalServer {
  const { live, log } = deps;
  const now = deps.now ?? Date.now;
  const kept = new Map<string, { readonly until: number; readonly charts: Charts }>();

  /** Adding up a long history holds up the answers for a moment, so the result is kept. */
  const chartsFor = (days: ChartDays, offsetMin: number): Charts | undefined => {
    const key = `${String(days)} ${String(offsetMin)}`;
    for (const [each, { until }] of kept) if (until <= now()) kept.delete(each);
    const found = kept.get(key)?.charts;
    if (found !== undefined) return found;
    const charts = deps.charts(days, offsetMin);
    if (charts !== undefined) kept.set(key, { until: now() + CHARTS_KEPT_MS, charts });
    return charts;
  };

  const history = (response: ServerResponse, query: URLSearchParams): void => {
    const days = DAYS.get(query.get("days"));
    const offsetMin = Number(query.get("offset") ?? "0");
    if (days === undefined || !isOffset(offsetMin)) {
      fail(response, 400, "invalid_request", "days must be 1, 7 or 30, offset minutes from UTC");
      return;
    }
    const charts = chartsFor(days, offsetMin);
    if (charts === undefined) fail(response, 503, "no_history", "No history is stored");
    else json(response, 200, charts);
  };

  const stream = (response: ServerResponse): void => {
    if (live.size >= MAX_WATCHERS) {
      fail(response, 503, "too_many_viewers", "Too many pages are open");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    response.flushHeaders();
    const stop = live.watch((state) => {
      response.write(`data: ${JSON.stringify(state)}\n\n`);
      if (response.writableLength <= MAX_UNREAD_BYTES) return;
      stop();
      response.destroy();
    });
    response.on("close", stop);
  };

  const server: Server = createServer({ maxHeaderSize: 8 * 1024 }, (request, response) => {
    for (const [name, value] of Object.entries(LOCAL_HEADERS)) response.setHeader(name, value);
    const [path = "", query = ""] = (request.url ?? "").split("?", 2);
    const refused = refusal(request, portOf(server), path === "/");
    if (refused !== undefined) {
      response.setHeader("Connection", "close");
      fail(response, refused.status, refused.code, refused.message);
      return;
    }
    const file = deps.page.get(path);
    if (file !== undefined) {
      response.writeHead(200, { "Content-Type": file.type });
      response.end(file.body);
    } else if (path === "/live") stream(response);
    else if (path === "/history") history(response, new URLSearchParams(query));
    else fail(response, 404, "not_found", "Not found");
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;

  const listening = new Promise<number | undefined>((resolve) => {
    server.on("error", (error: NodeJS.ErrnoException) => {
      log.warn({ code: error.code, port: deps.port }, "could not open the port of the local page");
      resolve(undefined);
    });
    server.listen(deps.port, deps.address, () => {
      const port = portOf(server);
      log.info({ port }, "the local page is open");
      resolve(port);
    });
  });
  return {
    listening,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

function portOf(server: Server): number {
  // Safe: a server that listens on a port, not on a pipe, has this shape; before that it is null.
  return (server.address() as AddressInfo | null)?.port ?? 0;
}
