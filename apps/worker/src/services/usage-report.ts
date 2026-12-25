import { readPage, type Page } from "./paging.js";
import type {
  RequestLogEntry,
  RequestLogQuery,
  UsageGroup,
  UsageReportStore,
  UsageSummaryQuery,
} from "./ports.js";

// Usage for the dashboard, read from `request_logs` (DATA_MODEL "Usage and metrics").

export const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

export interface UsageTotals {
  readonly requests: number;
  /** `cancelled` requests are not errors. */
  readonly errors: number;
  readonly cancelled: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Successful requests that had to load the model first. The average leaves them out. */
  readonly coldStarts: number;
  /** Over successful requests with the model loaded; null without any. */
  readonly avgTokensPerSec: number | null;
}

export interface UsageBucket extends UsageTotals {
  /** `YYYY-MM-DD`, a model name or an app id. Null: no known model, or no app. */
  readonly key: string | null;
}

export interface UsageSummary {
  readonly buckets: UsageBucket[];
  readonly totals: UsageTotals;
}

type Sums = Omit<UsageGroup, "key">;

const NOTHING: Sums = {
  requests: 0,
  errors: 0,
  cancelled: 0,
  promptTokens: 0,
  completionTokens: 0,
  coldStarts: 0,
  tokensPerSecSum: 0,
  tokensPerSecCount: 0,
};

const add = (a: Sums, b: Sums): Sums => ({
  requests: a.requests + b.requests,
  errors: a.errors + b.errors,
  cancelled: a.cancelled + b.cancelled,
  promptTokens: a.promptTokens + b.promptTokens,
  completionTokens: a.completionTokens + b.completionTokens,
  coldStarts: a.coldStarts + b.coldStarts,
  tokensPerSecSum: a.tokensPerSecSum + b.tokensPerSecSum,
  tokensPerSecCount: a.tokensPerSecCount + b.tokensPerSecCount,
});

const totals = (s: Sums): UsageTotals => ({
  requests: s.requests,
  errors: s.errors,
  cancelled: s.cancelled,
  promptTokens: s.promptTokens,
  completionTokens: s.completionTokens,
  coldStarts: s.coldStarts,
  avgTokensPerSec:
    s.tokensPerSecCount === 0
      ? null
      : Math.round((s.tokensPerSecSum / s.tokensPerSecCount) * 100) / 100,
});

/** The store counts days since 1970 in the owner's time zone; days without requests are added. */
function dayBuckets(groups: readonly UsageGroup[], query: UsageSummaryQuery): UsageBucket[] {
  const day = (at: number) => Math.floor((at + query.utcOffsetMinutes * MINUTE_MS) / DAY_MS);
  const byDay = new Map(groups.map((group) => [Number(group.key), group]));
  const buckets: UsageBucket[] = [];
  for (let d = day(query.from); d <= day(query.to - 1); d++) {
    const key = new Date(d * DAY_MS).toISOString().slice(0, 10);
    buckets.push({ key, ...totals(byDay.get(d) ?? NOTHING) });
  }
  return buckets;
}

/** Most requests first. */
const namedBuckets = (groups: readonly UsageGroup[]): UsageBucket[] =>
  groups
    .map((group) => ({ key: group.key === null ? null : String(group.key), ...totals(group) }))
    .sort((a, b) => b.requests - a.requests || (a.key ?? "").localeCompare(b.key ?? ""));

export class UsageReportService {
  constructor(private readonly store: UsageReportStore) {}

  async summary(query: UsageSummaryQuery): Promise<UsageSummary> {
    const groups = await this.store.summary(query);
    return {
      buckets: query.groupBy === "day" ? dayBuckets(groups, query) : namedBuckets(groups),
      totals: totals(groups.reduce<Sums>(add, NOTHING)),
    };
  }

  requests(
    query: RequestLogQuery,
    limit: number,
    after?: RequestLogQuery["after"],
  ): Promise<Page<RequestLogEntry>> {
    return readPage(limit, (n) => this.store.requests({ ...query, after }, n));
  }
}
