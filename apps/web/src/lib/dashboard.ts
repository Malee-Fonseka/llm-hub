import type { NodeStatus, UsageBucket, UsageTotals } from "@/lib/dashboard-api";
import { formatCount, formatMemory } from "@/lib/format";

// What the dashboard shows, worked out from the API's answers. Pure functions.

export const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const YEAR_MS = 365 * DAY_MS;

/** Shown where there is no value: never 0, which would look like a reading. */
export const NONE = "–";

/** Minutes east of UTC, as `/api/usage/summary` wants it. */
export const utcOffsetAt = (now: number): number => 0 - new Date(now).getTimezoneOffset();

/** The last `days` days including today, from midnight to midnight in the owner's time zone. */
export function lastDays(days: number, now: number, utcOffset: number) {
  const offsetMs = utcOffset * MINUTE_MS;
  const today = Math.floor((now + offsetMs) / DAY_MS) * DAY_MS - offsetMs;
  return { from: today - (days - 1) * DAY_MS, to: today + DAY_MS, utcOffset };
}

// ── The PC ──────────────────────────────────────────────────────────────────────────────────────

/** What a paused PC is still doing. */
export function pauseProgress({ online, unloadPending, queue }: NodeStatus): string {
  if (queue.inFlight > 0) {
    return `Finishing ${String(queue.inFlight)} ${queue.inFlight === 1 ? "request" : "requests"}, then freeing the GPU memory.`;
  }
  if (!unloadPending) return "New requests are refused until you resume.";
  return online
    ? "Freeing the GPU memory."
    : "The GPU memory is freed when your PC is connected again.";
}

export function queueText({ queue, nodeInfo }: Pick<NodeStatus, "queue" | "nodeInfo">): string {
  const { inFlight, waiting } = queue;
  const limit = nodeInfo?.maxConcurrency ?? 1;
  if (inFlight === 0 && waiting === 0) {
    return limit === 1 ? "Idle" : `Idle, up to ${String(limit)} at once`;
  }
  const running = limit === 1 ? String(inFlight) : `${String(inFlight)} of ${String(limit)}`;
  return `${running} running, ${String(waiting)} waiting`;
}

/** When the PC drops an idle model. `keep_alive -1` arrives as a time far in the future. */
export function unloadText(expiresAt: number | undefined, now: number): string | null {
  if (expiresAt === undefined) return null;
  const left = expiresAt - now;
  if (left > YEAR_MS) return "kept loaded";
  if (left < MINUTE_MS) return "unloads in under a minute";
  const minutes = Math.round(left / MINUTE_MS);
  return minutes < 120
    ? `unloads in ${String(minutes)} min`
    : `unloads in ${String(Math.round(minutes / 60))} h`;
}

// ── Usage ───────────────────────────────────────────────────────────────────────────────────────

export interface Tile {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

export const formatSeconds = (ms: number | null): string =>
  ms === null ? NONE : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;

export function todayTiles(t: UsageTotals): Tile[] {
  const cold = t.coldStarts;
  return [
    {
      label: "Requests",
      value: formatCount(t.requests),
      hint: t.cancelled === 0 ? "None cancelled" : `${formatCount(t.cancelled)} cancelled`,
    },
    {
      label: "Tokens",
      value: formatCount(t.promptTokens + t.completionTokens),
      hint: `${formatCount(t.promptTokens)} in, ${formatCount(t.completionTokens)} out`,
    },
    {
      label: "Error rate",
      value: t.requests === 0 ? NONE : percent(t.errors / t.requests),
      hint: t.errors === 1 ? "1 failed" : `${formatCount(t.errors)} failed`,
    },
    {
      label: "Speed",
      value: t.avgTokensPerSec === null ? NONE : `${t.avgTokensPerSec.toFixed(1)} tok/s`,
      // The average leaves out requests that had to load the model first.
      hint:
        cold === 0
          ? "Average"
          : `Average without ${String(cold)} cold ${cold === 1 ? "start" : "starts"}`,
    },
  ];
}

/** One failure among many must not show as 0%. */
function percent(share: number): string {
  const value = share * 100;
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(value === 0 || value >= 10 ? 0 : 1)}%`;
}

export interface DayPoint {
  /** `YYYY-MM-DD` */
  readonly day: string;
  readonly answered: number;
  readonly failed: number;
  readonly cancelled: number;
}

export const dayPoints = (buckets: readonly UsageBucket[]): DayPoint[] =>
  buckets.map((b) => ({
    day: b.key ?? "",
    answered: b.requests - b.errors - b.cancelled,
    failed: b.errors,
    cancelled: b.cancelled,
  }));

export const memoryText = (used?: number, total?: number): string => {
  if (used === undefined) return NONE;
  return total === undefined
    ? formatMemory(used)
    : `${formatMemory(used)} of ${formatMemory(total)}`;
};
