import { formatDate } from "@/lib/format";
import { SOURCE_FILTERS, STATUSES } from "@/lib/logs-api";

// Filters in the page's address, and the texts of the request log. Pure functions.

export const LOG_PERIODS = [
  { days: 1, label: "Today" },
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
] as const;
const DEFAULT_DAYS = 7;

export interface LogFilters {
  readonly days: number;
  readonly app?: string | undefined;
  readonly model?: string | undefined;
  readonly status?: string | undefined;
  readonly source?: string | undefined;
}

const text = (value: string | null) => (value === null || value === "" ? undefined : value);
const oneOf = (values: readonly string[], value: string | null) =>
  value !== null && values.includes(value) ? value : undefined;

/** Reads the filters from the address. Values that cannot be right are ignored. */
export function readFilters(params: URLSearchParams): LogFilters {
  const days = Number(params.get("days"));
  return {
    days: LOG_PERIODS.some((p) => p.days === days) ? days : DEFAULT_DAYS,
    app: text(params.get("app")),
    model: text(params.get("model")),
    status: oneOf(STATUSES, params.get("status")),
    source: oneOf(SOURCE_FILTERS, params.get("source")),
  };
}

/** The address for these filters, without the ones that are not set. */
export function writeFilters(filters: LogFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters) as [string, string | number | undefined][]) {
    if (value === undefined || value === "" || (name === "days" && value === DEFAULT_DAYS))
      continue;
    params.set(name, String(value));
  }
  return params;
}

export const STATUS_LABELS = { ok: "Answered", error: "Failed", cancelled: "Cancelled" } as const;
export const SOURCE_LABELS = {
  api: "API",
  chat: "Chat",
  playground: "Playground",
  system: "System",
} as const;

/** Names by id; undefined until the list of applications has loaded. */
export type AppNames = ReadonlyMap<string, string> | undefined;

export const appNames = (
  apps: readonly { readonly id: string; readonly name: string }[] | undefined,
): AppNames => apps && new Map(apps.map(({ id, name }) => [id, name]));

/** Logs outlive the application. Without the list it is not certain that it is gone. */
export const appLabel = (names: AppNames, id: string): string =>
  names === undefined ? "Unknown application" : (names.get(id) ?? "Deleted application");

/** Why a request failed, for the codes of API.md that the log can hold. */
const FAILURES: Readonly<Record<string, string>> = {
  node_offline: "Your PC was offline.",
  node_paused: "Your PC was paused.",
  node_disconnected: "Your PC lost its connection during the answer.",
  queue_full: "Too many requests were already waiting.",
  key_queue_full: "Too many requests of this API key were already waiting.",
  queue_timeout: "It waited too long for its turn.",
  rate_limited: "The API key sent too many requests in a minute.",
  quota_exceeded: "The API key had used up its tokens for the month.",
  model_not_found: "No model or alias with this name could be used.",
  model_not_allowed: "The API key may not use this model.",
  engine_error: "The model could not finish the answer.",
  timeout: "The model took too long.",
  storage_unavailable: "The database could not be reached.",
};

/** An unknown code (from a newer version) gets a general sentence; the page shows the code too. */
export const failureReason = (code: string | null): string =>
  FAILURES[code ?? ""] ?? "Something went wrong.";

// ── Days ────────────────────────────────────────────────────────────────────────────────────────

export interface DayGroup<T> {
  readonly label: string;
  readonly entries: readonly T[];
}

/** Splits a list that is sorted by time at each midnight of the owner's time zone. */
export function groupByDay<T extends { readonly at: number }>(
  entries: readonly T[],
  now: number,
): DayGroup<T>[] {
  const today = formatDate(now);
  const before = new Date(now);
  before.setDate(before.getDate() - 1); // not 24 hours: a day can have 23 or 25
  const yesterday = formatDate(before.getTime());

  const groups: { label: string; entries: T[] }[] = [];
  for (const entry of entries) {
    const date = formatDate(entry.at);
    const label = date === today ? "Today" : date === yesterday ? "Yesterday" : date;
    const last = groups.at(-1);
    if (last?.label === label) last.entries.push(entry);
    else groups.push({ label, entries: [entry] });
  }
  return groups;
}
