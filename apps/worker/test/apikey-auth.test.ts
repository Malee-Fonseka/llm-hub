import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webCrypto } from "../src/adapters/crypto.js";
import { createApp } from "../src/app.js";
import { apiKeys } from "../src/db/schema.js";
import { LAST_USED_THROTTLE_MS } from "../src/services/api-key-auth.js";
import { callV1, newApiKey } from "./api-key-helpers.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db, resetAuthTables, resetServingTables } from "./db-helpers.js";

// SECURITY §14: wrong secret, revoked, expired, deleted app, malformed → identical 401.

const REFUSED = {
  error: {
    message: "Invalid API key",
    type: "authentication_error",
    param: null,
    code: "invalid_api_key",
  },
};

let now: number;
let lines: string[];
const app = createApp({ clock: { now: () => now } });
app.get("/v1/test/key", (c) => c.json(c.get("apiKey")));

const call = (key?: string, init?: RequestInit) => callV1(app, "/v1/test/key", key, init);
const newKey = (settings = {}) => newApiKey(settings, () => now);
const lastUsed = async (id: string) =>
  (await db().select().from(apiKeys).where(eq(apiKeys.id, id)))[0]?.lastUsedAt;
const logged = (msg: string) =>
  lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === msg);

beforeEach(async () => {
  await resetAuthTables();
  await resetServingTables();
  now = Date.now();
  lines = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a refused key", () => {
  it("gets the same 401 whatever the reason, and only the log says which", async () => {
    const good = await newKey();
    const revoked = await newKey();
    const expired = await newKey({ expiresAt: now + 1 });
    const deleted = await newKey();
    await db().update(apiKeys).set({ revokedAt: now }).where(eq(apiKeys.id, revoked.id));
    await db().delete(apiKeys).where(eq(apiKeys.id, deleted.id));
    now += 1;
    const secret = good.key.slice(-43);
    const flipped = `${good.key.slice(0, -1)}${good.key.endsWith("A") ? "B" : "A"}`;

    const cases: [reason: string, headers: Record<string, string>, keyId?: string][] = [
      ["missing", {}],
      ["missing", { Authorization: `Basic ${good.key}` }],
      ["missing", { Authorization: "Bearer" }],
      ["missing", { "x-api-key": good.key }],
      ["malformed", { Authorization: "Bearer sk-something" }],
      ["malformed", { Authorization: `Bearer ${good.key}x` }],
      ["unknown", { Authorization: `Bearer llmh_000000000000_${secret}` }, "000000000000"],
      ["wrong_secret", { Authorization: `Bearer ${flipped}` }, good.keyId],
      ["revoked", { Authorization: `Bearer ${revoked.key}` }, revoked.keyId],
      ["expired", { Authorization: `Bearer ${expired.key}` }, expired.keyId],
      ["unknown", { Authorization: `Bearer ${deleted.key}` }, deleted.keyId],
    ];
    const bodies = new Set<string>();
    for (const [reason, headers, keyId] of cases) {
      lines.length = 0;
      const res = await call(undefined, { headers });
      expect(res.status, reason).toBe(401);
      bodies.add(await res.text());
      expect(logged("apikey.auth_failed"), reason).toEqual([
        {
          level: "warn",
          msg: "apikey.auth_failed",
          requestId: res.headers.get("x-request-id"),
          reason,
          ...(keyId === undefined ? {} : { keyId }),
        },
      ]);
    }
    expect([...bodies]).toEqual([JSON.stringify(REFUSED)]);
    expect((await db().select().from(apiKeys)).every((k) => k.lastUsedAt === null)).toBe(true);
  });

  it("does the HMAC step for an unknown key id too", async () => {
    const hmac = vi.fn((key: string, data: string) => webCrypto.hmacSha256(key, data));
    const spied = createApp({ crypto: { ...webCrypto, hmacSha256: hmac } });
    await callV1(spied, "/v1/models", `llmh_000000000000_${"A".repeat(43)}`);
    expect(hmac).toHaveBeenCalledTimes(1);
  });

  it("never reaches a route, and does not touch D1 when badly formed", async () => {
    const handler = vi.fn();
    const closed = createApp();
    closed.post("/v1/test/never", (c) => {
      handler();
      return c.text("ok");
    });
    const prepare = vi.spyOn(env.DB, "prepare");
    const res = await callV1(closed, "/v1/test/never", "nonsense", { method: "POST", body: "x" });
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe("a valid key", () => {
  it("passes its limits to the route, and its public id to the access log", async () => {
    const settings = { rpmLimit: 7, monthlyTokenQuota: 500, expiresAt: now + 60_000 };
    const key = await newKey(settings);
    const res = await call(key.key);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      apiKeyId: key.id,
      appId: key.appId,
      keyId: key.keyId,
      allowedModels: null,
      rpmLimit: 7,
      monthlyTokenQuota: 500,
      lastUsedAt: null,
    });
    expect(logged("request")).toMatchObject([{ status: 200, keyId: key.keyId }]);
  });

  it("accepts any case of the scheme", async () => {
    const { key } = await newKey();
    expect((await call(undefined, { headers: { Authorization: `bearer ${key}` } })).status).toBe(
      200,
    );
  });

  it("stops working at the next request after revoke, delete or expiry", async () => {
    const revoked = await newKey();
    const deleted = await newKey();
    const expiring = await newKey({ expiresAt: now + 10 });
    for (const { key } of [revoked, deleted, expiring]) {
      expect((await call(key)).status).toBe(200);
    }
    await resetAuthTables();
    await addAdmin();
    const headers = apiHeaders(await newSession(true));
    const steps = [
      ["POST", `/api/keys/${revoked.id}/revoke`, 200],
      ["POST", `/api/keys/${deleted.id}/revoke`, 200],
      ["DELETE", `/api/apps/${deleted.appId}`, 204],
    ] as const;
    for (const [method, path, status] of steps) {
      const res = await app.request(`${API_BASE}${path}`, { method, headers }, env);
      expect(res.status).toBe(status);
    }
    expect((await call(revoked.key)).status).toBe(401);
    expect((await call(deleted.key)).status).toBe(401);
    now += 9;
    expect((await call(expiring.key)).status).toBe(200);
    now += 1;
    expect((await call(expiring.key)).status).toBe(401);
  });

  it("gets 404 for an unknown path, where a visitor without a key gets 401", async () => {
    const { key } = await newKey();
    expect((await callV1(app, "/v1/nope", key)).status).toBe(404);
    for (const path of ["/v1", "/v1/nope", "/v1/models"]) {
      expect((await callV1(app, path)).status, path).toBe(401);
    }
  });
});

describe("last_used_at", () => {
  it("is written once a minute at most", async () => {
    const { key, id } = await newKey();
    const first = now;
    await call(key);
    expect(await lastUsed(id)).toBe(first);
    now = first + LAST_USED_THROTTLE_MS - 1;
    await call(key);
    expect(await lastUsed(id)).toBe(first);
    now += 1;
    await call(key);
    expect(await lastUsed(id)).toBe(now);
  });

  it("does not affect the request when the write fails", async () => {
    const { key } = await newKey();
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.startsWith("update")) throw new Error("D1_ERROR: over the daily limit");
      return prepare(sql);
    });
    expect((await call(key)).status).toBe(200);
    expect(logged("apikey.touch_failed")).toHaveLength(1);
  });
});

describe("failures and boundaries", () => {
  it("answers 503 when D1 fails, not 401", async () => {
    const { key, keyId } = await newKey();
    vi.spyOn(env.DB, "prepare").mockImplementation(() => {
      throw new Error("D1_ERROR: over the daily limit");
    });
    const res = await call(key);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: { type: "server_error", code: "storage_unavailable" },
    });
    expect(logged("apikey.lookup_failed")).toMatchObject([{ level: "error", keyId }]);
  });

  it("never logs the key, its secret or its HMAC", async () => {
    const { key, id } = await newKey();
    const [row] = await db().select().from(apiKeys).where(eq(apiKeys.id, id));
    const hmac = row?.secretHmac ?? "";
    expect(hmac).toHaveLength(43);
    await call(key);
    await call(`${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`);
    await call(`${key}x`);
    vi.spyOn(env.DB, "prepare").mockImplementation(() => {
      throw new Error("down");
    });
    await call(key);
    expect(lines.length).toBeGreaterThan(5);
    const text = lines.join("\n");
    // Without its last character, so the altered keys are covered too.
    expect(text).not.toContain(key.slice(-43, -1));
    expect(text).not.toContain(hmac);
  });

  it("keeps login sessions and API keys apart", async () => {
    await addAdmin();
    const session = await newSession(true);
    const cookie = { Cookie: `__Host-session=${session}` };
    expect((await call(undefined, { headers: cookie })).status).toBe(401);
    const { key } = await newKey();
    const res = await callV1(app, "/api/models", key);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthenticated" } });
  });
});
