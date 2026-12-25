import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { dbFor } from "../src/db/client.js";
import { auditLog, requestLogs } from "../src/db/schema.js";
import { AuditRepository } from "../src/repositories/audit.js";
import { UsageReportRepository } from "../src/repositories/usage-report.js";
import { AUDIT_CATEGORIES, type AuditAction } from "../src/services/audit-actions.js";
import { decodeCursor, encodeCursor } from "../src/services/paging.js";
import type { AuditRow, RequestLogEntry } from "../src/services/ports.js";
import { DAY_MS, type UsageSummary } from "../src/services/usage-report.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db, resetAuthTables, resetServingTables } from "./db-helpers.js";

const app = createApp();
const DAY0 = Date.UTC(2026, 11, 10);
const HOUR = 3_600_000;
const id = (n: number) => `0193b7f2-6c1e-7a3b-8c4d-${String(n).padStart(12, "0")}`;
const APP_A = id(901);
const APP_B = id(902);
const QWEN = "qwen3:1.7b";
const GEMMA = "gemma3:1b";

let token: string;

async function get(path: string, params: Record<string, string | number> = {}) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await app.request(
    `${API_BASE}${path}?${query.toString()}`,
    { headers: apiHeaders(token) },
    env,
  );
  return { status: res.status, json: await res.json() };
}

const summary = async (params: Record<string, string | number>): Promise<UsageSummary> => {
  const res = await get("/api/usage/summary", { from: DAY0, to: DAY0 + 3 * DAY_MS, ...params });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as UsageSummary;
};

interface PageOf<T> {
  items: T[];
  nextCursor: string | null;
}

/** Follows `nextCursor` to the end. */
async function allPages<T>(path: string, params: Record<string, string | number>) {
  const pages: T[][] = [];
  let cursor: string | null = null;
  do {
    const res = await get(path, { ...params, ...(cursor === null ? {} : { cursor }) });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const page = res.json as PageOf<T>;
    pages.push(page.items);
    cursor = page.nextCursor;
  } while (cursor !== null && pages.length < 50);
  return pages;
}

function row(n: number, values: Partial<RequestLogEntry> = {}): RequestLogEntry {
  return {
    id: id(n),
    at: DAY0 + n,
    source: "api",
    appId: APP_A,
    apiKeyId: id(800),
    requestedModel: "chat-default",
    model: QWEN,
    stream: true,
    status: "ok",
    errorCode: null,
    httpStatus: 200,
    promptTokens: 10,
    completionTokens: 20,
    queueMs: 0,
    ttftMs: 200,
    totalMs: 600,
    loadMs: 1,
    evalMs: 400,
    tokensPerSec: 50,
    ...values,
  };
}

const unfinished = {
  promptTokens: null,
  completionTokens: null,
  loadMs: null,
  evalMs: null,
  tokensPerSec: null,
};

/** D1 allows 100 bound parameters per statement, so the rows go in one by one. */
async function seed(rows: RequestLogEntry[]): Promise<void> {
  const [first, ...rest] = rows.map((r) => db().insert(requestLogs).values(r));
  if (first !== undefined) await db().batch([first, ...rest]);
}

beforeEach(async () => {
  await resetAuthTables();
  await resetServingTables();
  await addAdmin();
  token = await newSession(true);
});

describe("GET /api/usage/summary", () => {
  beforeEach(() =>
    seed([
      row(1),
      row(2, { tokensPerSec: 25.25, model: GEMMA, appId: APP_B }),
      // A cold start, a failure, a cancel and a refusal.
      row(3, { loadMs: 39_000, tokensPerSec: 0.7 }),
      row(4, { ...unfinished, status: "error", httpStatus: 502, tokensPerSec: 900 }),
      row(5, { ...unfinished, status: "cancelled", httpStatus: 499, tokensPerSec: 900 }),
      row(6, { ...unfinished, status: "error", httpStatus: 404, model: null }),
      // Two days later, in the evening (UTC), from the chat.
      row(7, { at: DAY0 + 2 * DAY_MS + 20 * HOUR, source: "chat", appId: null }),
      // Outside the range: `to` is not included.
      row(8, { at: DAY0 - 1 }),
      row(9, { at: DAY0 + 3 * DAY_MS }),
    ]),
  );

  it("adds up each day, with zeros for a day without requests", async () => {
    const { buckets, totals } = await summary({ groupBy: "day" });
    expect(buckets).toEqual([
      {
        key: "2026-12-10",
        requests: 6,
        errors: 2,
        cancelled: 1,
        promptTokens: 30,
        completionTokens: 60,
        coldStarts: 1,
        avgTokensPerSec: 37.63, // of 50 and 25.25: not the cold start, the failure or the cancel
      },
      {
        key: "2026-12-11",
        requests: 0,
        errors: 0,
        cancelled: 0,
        promptTokens: 0,
        completionTokens: 0,
        coldStarts: 0,
        avgTokensPerSec: null,
      },
      expect.objectContaining({ key: "2026-12-12", requests: 1, avgTokensPerSec: 50 }),
    ]);
    // Over all requests, not an average of the days' averages.
    expect(totals).toEqual({
      requests: 7,
      errors: 2,
      cancelled: 1,
      promptTokens: 40,
      completionTokens: 80,
      coldStarts: 1,
      avgTokensPerSec: 41.75,
    });
  });

  it("starts days at the owner's midnight", async () => {
    const days = async (utcOffset: number) =>
      (await summary({ groupBy: "day", utcOffset })).buckets.map((b) => [b.key, b.requests]);
    // India: 20:00 UTC is 01:30 on the next day.
    expect(await days(330)).toEqual([
      ["2026-12-10", 6],
      ["2026-12-11", 0],
      ["2026-12-12", 0],
      ["2026-12-13", 1],
    ]);
    expect(await days(-300)).toEqual([
      ["2026-12-09", 6],
      ["2026-12-10", 0],
      ["2026-12-11", 0],
      ["2026-12-12", 1],
    ]);
  });

  it("splits exactly at local midnight", async () => {
    await resetServingTables();
    const midnight = DAY0 - 5.5 * HOUR; // 00:00 in India
    await seed([row(1, { at: midnight - 1 }), row(2, { at: midnight })]);
    const { buckets } = await summary({
      groupBy: "day",
      utcOffset: 330,
      from: midnight - DAY_MS,
      to: midnight + DAY_MS,
    });
    expect(buckets.map((b) => [b.key, b.requests])).toEqual([
      ["2026-12-09", 1],
      ["2026-12-10", 1],
    ]);
  });

  it("groups by model and app, most requests first, with null for neither", async () => {
    const keys = async (groupBy: string) =>
      (await summary({ groupBy })).buckets.map((b) => [b.key, b.requests]);
    expect(await keys("model")).toEqual([
      [QWEN, 5],
      [null, 1],
      [GEMMA, 1],
    ]);
    expect(await keys("app")).toEqual([
      [APP_A, 5],
      [null, 1],
      [APP_B, 1],
    ]);
  });

  it("filters by source, and answers a period without requests", async () => {
    expect((await summary({ groupBy: "model", source: "chat" })).totals.requests).toBe(1);
    const empty = await summary({ groupBy: "app", source: "playground" });
    expect(empty).toMatchObject({ buckets: [], totals: { requests: 0, avgTokensPerSec: null } });
  });
});

describe("GET /api/usage/requests", () => {
  const period = { from: DAY0, to: DAY0 + DAY_MS };
  const list = async (params: Record<string, string | number>) =>
    (await allPages<RequestLogEntry>("/api/usage/requests", { ...period, ...params }))
      .flat()
      .map((r) => r.id);

  it("returns whole rows, newest first", async () => {
    await seed([row(1), row(2, { status: "error", errorCode: "engine_error", httpStatus: 502 })]);
    const res = await get("/api/usage/requests", period);
    expect(res.json).toEqual({
      items: [row(2, { status: "error", errorCode: "engine_error", httpStatus: 502 }), row(1)],
      nextCursor: null,
    });
  });

  it("pages without gaps or duplicates, also within one millisecond", async () => {
    // Rows 1–3 and 4–9 share a timestamp.
    const rows = Array.from({ length: 12 }, (_, i) =>
      row(i + 1, { at: DAY0 + (i < 3 ? 1 : i < 9 ? 2 : i) }),
    );
    await seed(rows);
    const expected = rows.map((r) => r.id).reverse();
    for (const limit of [1, 4, 5, 12]) {
      const pages = await allPages<RequestLogEntry>("/api/usage/requests", { ...period, limit });
      expect(pages.flat().map((r) => r.id)).toEqual(expected);
      expect(pages).toHaveLength(Math.ceil(12 / limit));
    }
  });

  it("keeps its place when new requests arrive", async () => {
    await seed([row(1), row(2), row(3)]);
    const first = (await get("/api/usage/requests", { ...period, limit: 2 }))
      .json as PageOf<RequestLogEntry>;
    await seed([row(4)]);
    const cursor = first.nextCursor ?? "";
    const next = await get("/api/usage/requests", { ...period, limit: 2, cursor });
    expect((next.json as PageOf<RequestLogEntry>).items.map((r) => r.id)).toEqual([id(1)]);
  });

  it("filters, alone and together", async () => {
    await seed([
      row(1),
      row(2, { appId: APP_B }),
      row(3, { model: GEMMA }),
      row(4, { status: "cancelled" }),
      row(5, { source: "playground", appId: null }), // from before version 2
      row(6, { appId: APP_B, status: "cancelled" }),
      row(7, { at: period.to }),
    ]);
    expect(await list({})).toEqual([6, 5, 4, 3, 2, 1].map(id));
    expect(await list({ appId: APP_B, limit: 1 })).toEqual([6, 2].map(id));
    expect(await list({ model: GEMMA })).toEqual([id(3)]);
    expect(await list({ status: "cancelled" })).toEqual([6, 4].map(id));
    expect(await list({ source: "playground" })).toEqual([id(5)]);
    expect(await list({ appId: APP_B, status: "cancelled", model: QWEN })).toEqual([id(6)]);
  });
});

describe("GET /api/audit", () => {
  it("pages newest first, also within one millisecond", async () => {
    const entries = Array.from({ length: 7 }, (_, i) => ({
      id: id(i + 1),
      at: DAY0 + (i < 5 ? 0 : i),
      action: "key.create" as const,
      targetType: "api_key",
      targetId: id(700),
      details: { n: i },
      ip: "203.0.113.9",
    }));
    const audit = new AuditRepository(db());
    for (const entry of entries) await audit.write(entry);
    const pages = await allPages<AuditRow>("/api/audit", { limit: 3 });
    expect(pages.map((p) => p.length)).toEqual([3, 3, 1]);
    expect(pages.flat()).toEqual(entries.reverse());
    expect((await allPages<AuditRow>("/api/audit", {})).flat()).toHaveLength(7);
  });

  it("filters by category, and shows an unknown action only without one", async () => {
    const actions = {
      security: ["auth.login", "auth.login_failed"],
      changes: ["app.delete", "app.archive", "key.create", "model.pull", "alias.set"],
      pc: ["node.connected", "node.pause"],
      none: ["future.thing", "authx.login", "node"],
    };
    const all = Object.values(actions).flat();
    for (const [i, action] of all.entries()) {
      await db()
        .insert(auditLog)
        .values({ id: id(i), at: DAY0 + i, action });
    }
    const listed = async (params: Record<string, string>) =>
      (await allPages<AuditRow>("/api/audit", params))
        .flat()
        .map((r) => r.action)
        .reverse();
    for (const category of AUDIT_CATEGORIES) {
      expect(await listed({ category }), category).toEqual(actions[category]);
    }
    expect(await listed({})).toEqual(all);
  });

  it("pages within a category without gaps or duplicates", async () => {
    const audit = new AuditRepository(db());
    const action = (i: number): AuditAction => (i % 3 === 0 ? "auth.login" : "node.connected");
    for (let i = 0; i < 21; i++) {
      await audit.write({ id: id(i), at: DAY0 + Math.floor(i / 10), action: action(i) });
    }
    const pages = await allPages<AuditRow>("/api/audit", { category: "security", limit: 3 });
    expect(pages.map((p) => p.length)).toEqual([3, 3, 1]);
    expect(pages.flat().map((r) => r.id)).toEqual([18, 15, 12, 9, 6, 3, 0].map(id));
  });

  it("can only write actions that have a category", () => {
    const good: AuditAction = "auth.login";
    // @ts-expect-error `chat` is in no category, so typecheck refuses to write it.
    const bad: AuditAction = "chat.deleted";
    expect([good, bad]).toHaveLength(2);
  });
});

describe("query parameters", () => {
  const period = { from: DAY0, to: DAY0 + DAY_MS };
  const refused = async (path: string, params: Record<string, string | number>, field: string) => {
    expect(await get(path, params), JSON.stringify(params)).toMatchObject({
      status: 400,
      json: { error: { code: "validation_failed", details: { fields: [field] } } },
    });
  };

  it("refuses a missing, empty or too long period", async () => {
    for (const path of ["/api/usage/summary", "/api/usage/requests"]) {
      const rest = path.endsWith("summary") ? { groupBy: "day" } : {};
      await refused(path, { ...rest, to: DAY0 }, "from");
      await refused(path, { ...rest, from: DAY0, to: DAY0 }, "to");
      await refused(path, { ...rest, from: DAY0, to: DAY0 + 90 * DAY_MS + 1 }, "to");
      await refused(path, { ...rest, from: "2026-12-10", to: DAY0 }, "from");
      const longest = await get(path, { ...rest, from: DAY0, to: DAY0 + 90 * DAY_MS });
      expect(longest.status).toBe(200);
    }
  });

  it("refuses unknown parameters and values", async () => {
    const bad: Record<string, string | number>[] = [
      { groupBy: "key" },
      { groupBy: "day", source: "web" },
      { groupBy: "day", utcOffset: 841 },
      { groupBy: "day", utcOffset: "5.5" },
      { groupBy: "day", offset: 330 },
    ];
    const fields = ["groupBy", "source", "utcOffset", "utcOffset", "(query)"];
    for (const [i, params] of bad.entries()) {
      await refused("/api/usage/summary", { ...period, ...params }, fields[i] ?? "");
    }
    await refused("/api/usage/requests", { ...period, appId: "x" }, "appId");
    await refused("/api/usage/requests", { ...period, status: "failed" }, "status");
    await refused("/api/usage/requests", { ...period, limit: 0 }, "limit");
    await refused("/api/audit", { limit: 101 }, "limit");
    await refused("/api/audit", { before: DAY0 }, "(query)");
    await refused("/api/audit", { category: "logins" }, "category");
    await refused("/api/audit", { category: "" }, "category");
  });

  it("refuses a cursor it did not make", async () => {
    const good = encodeCursor({ at: DAY0, id: id(1) });
    expect(decodeCursor(good)).toEqual({ at: DAY0, id: id(1) });
    const forged = ["", "x", "%%%", good.slice(0, -4), btoa(`${String(DAY0)}.abc`)];
    for (const cursor of forged) {
      await refused("/api/audit", { cursor }, "cursor");
      await refused("/api/usage/requests", { ...period, cursor }, "cursor");
    }
  });

  it("needs a full session", async () => {
    for (const session of ["", await newSession(false)]) {
      token = session;
      for (const path of ["/api/usage/summary", "/api/usage/requests", "/api/audit"]) {
        expect((await get(path)).status, path).toBe(401);
      }
    }
  });
});

describe("indexes", () => {
  const seen: { sql: string; params: unknown[] }[] = [];
  /** The real database, noting each statement and its parameters. */
  const recording = {
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => {
        seen.push({ sql, params });
        return env.DB.prepare(sql).bind(...params);
      },
    }),
  } as unknown as D1Database;
  const usage = new UsageReportRepository(dbFor(recording));

  /** Which index the statement of `run` uses, and how many rows D1 says it read. */
  async function inspect(run: () => Promise<unknown>) {
    seen.length = 0;
    await run();
    const [statement] = seen;
    if (statement === undefined) throw new Error("no statement seen");
    const { sql, params } = statement;
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ detail: string }>();
    const { meta } = await env.DB.prepare(sql)
      .bind(...params)
      .all();
    return { plan: plan.results.map((r) => r.detail).join("; "), read: meta.rows_read };
  }

  const ROWS = 400;
  const period = { from: DAY0, to: DAY0 + ROWS };

  beforeEach(async () => {
    const statuses = ["ok", "error", "cancelled"] as const;
    await seed(
      Array.from({ length: ROWS }, (_, n) =>
        row(n, { status: statuses[n % 3] ?? "ok", appId: n % 2 === 0 ? APP_A : APP_B }),
      ),
    );
  });

  it("reads only the period for a summary", async () => {
    for (const groupBy of ["day", "model", "app"] as const) {
      for (const source of [undefined, "api"] as const) {
        const { plan, read } = await inspect(() =>
          usage.summary({ from: DAY0 + 100, to: DAY0 + 200, groupBy, source, utcOffsetMinutes: 0 }),
        );
        expect(plan).toMatch(
          /SEARCH request_logs USING INDEX request_logs_at_idx \(at>\? AND at<\?/,
        );
        expect(read).toBeLessThanOrEqual(210);
      }
    }
  });

  it("uses an index for every filter combination, also on a late page", async () => {
    const after = { at: DAY0 + 60, id: id(60) };
    for (let bits = 0; bits < 32; bits++) {
      const query = {
        ...period,
        appId: bits & 1 ? APP_A : undefined,
        model: bits & 2 ? QWEN : undefined,
        status: bits & 4 ? ("ok" as const) : undefined,
        source: bits & 8 ? ("api" as const) : undefined,
        after: bits & 16 ? after : undefined,
      };
      const { plan } = await inspect(() => usage.requests(query, 11));
      expect(plan, JSON.stringify(query)).toMatch(/SEARCH request_logs USING INDEX \S+ \(.*at>\?/);
    }
    const late = await inspect(() => usage.requests({ ...period, after }, 11));
    expect(late.read).toBeLessThanOrEqual(30);
  });

  it("uses the audit log's index", async () => {
    await db()
      .insert(auditLog)
      .values({ id: id(1), at: DAY0, action: "x" });
    const audit = new AuditRepository(dbFor(recording));
    const { plan } = await inspect(() => audit.list(10, { at: DAY0 + 1, id: id(1) }));
    expect(plan).toContain("USING INDEX audit_log_at_idx");
  });

  it("follows the audit log's index for a category, and stops when the page is full", async () => {
    // Every 4th event is a login, so 11 of them are within the newest 44.
    const events = Array.from({ length: ROWS }, (_, n) => ({
      id: id(n),
      at: DAY0 + n,
      action: n % 4 === 0 ? "auth.login" : n % 4 === 1 ? "alias.set" : "node.connected",
    }));
    const [first, ...rest] = events.map((e) => db().insert(auditLog).values(e));
    if (first !== undefined) await db().batch([first, ...rest]);
    const audit = new AuditRepository(dbFor(recording));
    for (const category of AUDIT_CATEGORIES) {
      for (const after of [undefined, { at: DAY0 + 200, id: id(200) }]) {
        const { plan, read } = await inspect(() => audit.list(11, after, category));
        expect(plan, category).toMatch(/SEARCH audit_log USING INDEX audit_log_at_idx \(at<\?\)/);
        expect(read, category).toBeLessThanOrEqual(110);
      }
    }
  });
});
