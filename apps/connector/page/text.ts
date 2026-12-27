import type { LiveError } from "../src/local/live.js";

// Words, numbers and times, in the language and time zone of the browser.

export const NONE = "–";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact" });

export const formatTime = (at: number): string => time.format(at);
export const formatClock = (at: number): string => clock.format(at);
/** The day of a step that begins at midnight, also when the clocks change in between. */
export const formatDay = (at: number): string => day.format(at + DAY / 2);
export const formatDate = (at: number): string => day.format(at);
export const formatDateTime = (at: number): string => dateTime.format(at);
export const formatCount = (n: number): string => n.toLocaleString();
export const formatTick = (n: number): string => (n < 10_000 ? formatCount(n) : compact.format(n));
export const formatMemory = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`;
export const formatPercent = (n: number): string => `${String(Math.round(n))}%`;
export const formatDegrees = (n: number): string => `${String(Math.round(n))} °C`;
export const formatSeconds = (ms: number): string =>
  `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: ms < 1_000 ? 2 : 1 })} s`;

/** A step of a chart, such as "Dec 27, 14:00 – 15:00". */
export const formatStep = (at: number, ms: number): string =>
  ms >= DAY ? formatDay(at) : `${formatDate(at)}, ${formatTime(at)} – ${formatTime(at + ms)}`;

export function unloadText(expiresAt: number | undefined, now: number): string | null {
  if (expiresAt === undefined) return null;
  const left = expiresAt - now;
  if (left > 365 * DAY) return "stays loaded"; // Ollama's way to say "never"
  if (left <= MINUTE) return "unloads in less than a minute";
  return `unloads in ${String(Math.round(left / MINUTE))} min`;
}

const REQUEST_ERRORS: ReadonlyMap<string, string> = new Map([
  ["MODEL_NOT_FOUND", "The model is not installed."],
  ["ENGINE_ERROR", "Ollama could not finish the answer."],
  ["ENGINE_OOM", "The model did not fit into the graphics memory."],
]);
/** Close codes of the connection to the cloud (CONNECTOR_PROTOCOL.md §5). */
const HUB_ERRORS: ReadonlyMap<string, string> = new Map([
  ["1001", "The cloud ended the connection, for example for an update."],
  ["1006", "The connection broke, or the cloud could not be reached."],
  ["1012", "The cloud ended the connection, for example for an update."],
  ["4000", "Another connector took over."],
  ["4400", "The cloud did not understand this connector. Update both."],
]);

/** The page shows the code as well, so an unknown one gets a general sentence. */
export function errorText({ source, code }: LiveError): string {
  if (source === "request") return REQUEST_ERRORS.get(code) ?? "A request failed.";
  if (/^5\d\d$/.test(code)) return "The cloud answered with an error.";
  return HUB_ERRORS.get(code) ?? "The connection to the cloud ended.";
}
