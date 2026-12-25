import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { RetentionRepository } from "../src/repositories/retention.js";
import type { AgedTable, RetentionStore } from "../src/services/ports.js";
import { KEEP_DAYS, RetentionService, ROWS_PER_RUN } from "../src/services/retention.js";
import { db, resetAuthTables, resetServingTables } from "./db-helpers.js";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 20, 3);

let lines: string[];

beforeEach(async () => {
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });
  await resetAuthTables();
  await resetServingTables();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const run = (sqlText: string, ...values: (string | number)[]) =>
  env.DB.prepare(sqlText)
    .bind(...values)
    .run();

/** Adds one row per time. */
async function add(table: AgedTable, ...times: number[]): Promise<void> {
  const insert: Record<AgedTable, string> = {
    login_attempts:
      "INSERT INTO login_attempts (at, id, ip, success, stage) VALUES (?, ?, 'ip', 0, 'password')",
    audit_log: "INSERT INTO audit_log (at, id, action) VALUES (?, ?, 'x')",
    request_logs:
      "INSERT INTO request_logs (at, id, source, requested_model, stream, status, http_status) VALUES (?, ?, 'api', 'm', 0, 'ok', 200)",
  };
  for (const at of times) {
    await run(insert[table], at, crypto.randomUUID());
  }
}

async function times(table: AgedTable): Promise<number[]> {
  const { results } = await env.DB.prepare(`SELECT at FROM ${table} ORDER BY at`).all<{
    at: number;
  }>();
  return results.map((r) => r.at);
}

const service = (options: { rowsPerRun?: number; rowsPerBatch?: number } = {}) =>
  new RetentionService({
    store: new RetentionRepository(db()),
    clock: { now: () => NOW },
    ...options,
  });

const NOTHING = {
  sessions: 0,
  login_attempts: 0,
  audit_log: 0,
  request_logs: 0,
};

async function addOwner(): Promise<void> {
  await run(
    "INSERT INTO admin_user (id, username, password_hash, created_at, updated_at) VALUES ('u', 'owner', 'x', 1, 1)",
  );
}

const addSession = (id: string, expiresAt: number, lastSeenAt: number) =>
  run(
    "INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, mfa_passed) VALUES (?, 'u', 1, ?, ?, 1)",
    id,
    expiresAt,
    lastSeenAt,
  );

describe("retention", () => {
  it.each(KEEP_DAYS)("deletes from %s only what is older than %i days", async (table, days) => {
    const limit = NOW - days * DAY;
    await add(table, limit - 400 * DAY, limit - 1, limit, limit + 1, NOW);
    expect(await service().run()).toEqual({
      deleted: { ...NOTHING, [table]: 2 },
      failed: [],
      capped: false,
    });
    expect(await times(table)).toEqual([limit, limit + 1, NOW]);
  });

  it("keeps the periods of DATA_MODEL", () => {
    expect(Object.fromEntries(KEEP_DAYS)).toEqual({
      login_attempts: 7,
      audit_log: 365,
      request_logs: 90,
    });
  });

  it("deletes expired and unused sessions, and keeps the active one", async () => {
    await addOwner();
    await addSession("expired", NOW - 1, NOW - HOUR);
    await addSession("unused", NOW + DAY, NOW - 25 * HOUR);
    await addSession("active", NOW + DAY, NOW - 23 * HOUR);
    expect((await service().run()).deleted).toEqual({ ...NOTHING, sessions: 2 });
    const { results } = await env.DB.prepare("SELECT id_hash FROM sessions").all();
    expect(results).toEqual([{ id_hash: "active" }]);
  });

  it("stops at the nightly cap, small tables and oldest rows first, and continues next time", async () => {
    const old = (n: number) => Array.from({ length: n }, (_, i) => NOW - 400 * DAY + i);
    await add("request_logs", ...old(6).reverse(), NOW);
    await add("login_attempts", ...old(3));
    const capped = service({ rowsPerRun: 7, rowsPerBatch: 2 });

    expect(await capped.run()).toEqual({
      deleted: { ...NOTHING, login_attempts: 3, request_logs: 4 },
      failed: [],
      capped: true,
    });
    expect(await times("request_logs")).toEqual([NOW - 400 * DAY + 4, NOW - 400 * DAY + 5, NOW]);
    expect(await capped.run()).toMatchObject({ deleted: { request_logs: 2 }, capped: false });
    expect(await times("request_logs")).toEqual([NOW]);
  });

  it("stays under the free limits however much there is to delete", async () => {
    let queries = 0;
    let rows = 0;
    const endless: RetentionStore = {
      deleteOldest: (table, _before, limit) => {
        queries++;
        // One short batch per small table, then a request log that never ends.
        const count = table === "request_logs" ? limit : 1;
        rows += count;
        return Promise.resolve(count);
      },
      deleteExpiredSessions: () => {
        queries++;
        return Promise.resolve(0);
      },
    };
    const report = await new RetentionService({ store: endless, clock: { now: () => NOW } }).run();
    expect(report.capped).toBe(true);
    expect(rows).toBe(ROWS_PER_RUN);
    expect(queries).toBeLessThanOrEqual(15);
  });

  it("leaves everything else alone, also the monthly totals", async () => {
    await addOwner();
    await run(
      "INSERT INTO applications (id, name, created_at, updated_at) VALUES ('a', 'old', 1, 1)",
    );
    await run(
      "INSERT INTO api_keys (id, app_id, name, key_id, secret_hmac, last4, revoked_at, created_at) VALUES ('k', 'a', 'old', 'kid', 'h', '1234', 2, 1)",
    );
    await run("INSERT INTO key_usage_monthly VALUES ('k', '2020-01', 5, 500)");
    await run("INSERT INTO models (name, installed, updated_at) VALUES ('m', 0, 1)");
    await run("INSERT INTO model_aliases VALUES ('chat', 'm', 1)");
    expect((await service().run()).deleted).toEqual(NOTHING);
    for (const table of [
      "admin_user",
      "applications",
      "api_keys",
      "key_usage_monthly",
      "models",
      "model_aliases",
    ]) {
      expect(await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({ n: 1 });
    }
  });
});

describe("the nightly cron", () => {
  const cron = () =>
    Promise.resolve(
      worker.scheduled(
        createScheduledController({ cron: "0 3 * * *", scheduledTime: Date.now() }),
        env,
        { waitUntil: () => undefined } as unknown as ExecutionContext,
      ),
    );
  const lastLine = (): unknown => JSON.parse(lines.at(-1) ?? "null");

  it("cleans up by the real time and logs the counts; a second run finds nothing", async () => {
    const now = Date.now();
    await add("request_logs", now - 91 * DAY, now - 89 * DAY);
    await cron();
    expect(await times("request_logs")).toEqual([now - 89 * DAY]);
    expect(lastLine()).toMatchObject({
      level: "info",
      msg: "retention.done",
      ...NOTHING,
      request_logs: 1,
      capped: false,
    });
    await cron();
    expect(lastLine()).toMatchObject({ ...NOTHING });
  });

  it("goes on after a table that fails, and reports the run as failed", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const now = Date.now();
    await add("login_attempts", now - 8 * DAY);
    await add("request_logs", now - 91 * DAY);
    await env.DB.exec("ALTER TABLE audit_log RENAME TO audit_log_away");
    try {
      await expect(cron()).rejects.toThrow("Retention failed for: audit_log");
    } finally {
      await env.DB.exec("ALTER TABLE audit_log_away RENAME TO audit_log");
    }
    expect(errors.mock.calls.flat().join()).toContain("retention.failed");
    expect(await times("login_attempts")).toEqual([]);
    expect(await times("request_logs")).toEqual([]);
  });
});
