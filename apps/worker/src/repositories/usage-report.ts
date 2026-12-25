import { and, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/client.js";
import { requestLogs as logs } from "../db/schema.js";
import type {
  RequestLogEntry,
  RequestLogQuery,
  UsageGroup,
  UsageReportStore,
  UsageSummaryQuery,
} from "../services/ports.js";
import { olderThan } from "./paging.js";

/**
 * From this load time on, a request counts as a cold start. Ollama reports a small load time for
 * a model that is already in memory too.
 */
export const COLD_START_MS = 1000;

/** Reads `request_logs`. Every query has a range on `at`, so it uses one of the table's indexes. */
export class UsageReportRepository implements UsageReportStore {
  constructor(private readonly db: Db) {}

  async summary(query: UsageSummaryQuery): Promise<UsageGroup[]> {
    const count = (condition: SQL) => sql<number>`coalesce(sum(${condition}), 0)`;
    const total = (column: SQLiteColumn) => sql<number>`coalesce(sum(${column}), 0)`;
    const cold = sql`(${logs.status} = 'ok' and coalesce(${logs.loadMs}, 0) >= ${COLD_START_MS})`;
    const ifWarm = (column: SQLiteColumn) =>
      sql`case when ${logs.status} = 'ok' and coalesce(${logs.loadMs}, 0) < ${COLD_START_MS} then ${column} end`;

    return this.db
      .select({
        key: groupKey(query),
        requests: sql<number>`count(*)`,
        errors: count(sql`${logs.status} = 'error'`),
        cancelled: count(sql`${logs.status} = 'cancelled'`),
        promptTokens: total(logs.promptTokens),
        completionTokens: total(logs.completionTokens),
        coldStarts: count(cold),
        tokensPerSecSum: sql<number>`coalesce(sum(${ifWarm(logs.tokensPerSec)}), 0)`,
        tokensPerSecCount: sql<number>`count(${ifWarm(logs.tokensPerSec)})`,
      })
      .from(logs)
      .where(
        and(
          gte(logs.at, query.from),
          lt(logs.at, query.to),
          query.source === undefined ? undefined : eq(logs.source, query.source),
        ),
      )
      .groupBy(sql`1`);
  }

  async requests(query: RequestLogQuery, limit: number): Promise<RequestLogEntry[]> {
    const { from, to, after, appId, model, status, source } = query;
    return this.db
      .select()
      .from(logs)
      .where(
        and(
          gte(logs.at, from),
          after !== undefined && after.at < to
            ? olderThan(logs.at, logs.id, after)
            : lt(logs.at, to),
          appId === undefined ? undefined : eq(logs.appId, appId),
          model === undefined ? undefined : eq(logs.model, model),
          status === undefined ? undefined : eq(logs.status, status),
          source === undefined ? undefined : eq(logs.source, source),
        ),
      )
      .orderBy(desc(logs.at), desc(logs.id))
      .limit(limit);
  }
}

function groupKey({ groupBy, utcOffsetMinutes }: UsageSummaryQuery): SQL<string | number | null> {
  switch (groupBy) {
    case "day":
      // The cast keeps it an integer division: D1 may bind a JavaScript number as REAL.
      return sql`(${logs.at} + cast(${utcOffsetMinutes * 60_000} as integer)) / 86400000`;
    case "model":
      return sql`${logs.model}`;
    case "app":
      return sql`${logs.appId}`;
  }
}
