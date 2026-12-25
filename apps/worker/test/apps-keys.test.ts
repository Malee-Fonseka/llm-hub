import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webCrypto } from "../src/adapters/crypto.js";
import { createApp } from "../src/app.js";
import { apiKeys, applications, keyUsageMonthly, modelAliases, models } from "../src/db/schema.js";
import { parseEnv } from "../src/env.js";
import { apiKeyId, generateApiKey } from "../src/lib/api-key.js";
import { ApiKeyRepository } from "../src/repositories/api-keys.js";
import { ApplicationRepository } from "../src/repositories/apps.js";
import { AuditRepository } from "../src/repositories/audit.js";
import type { KeyListItem, KeyView } from "../src/services/keys.js";
import type { AppSummary } from "../src/services/ports.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { db, resetAuthTables, resetServingTables } from "./db-helpers.js";

const KEY_FORMAT = /^llmh_[0-9A-HJKMNP-TV-Z]{12}_[A-Za-z0-9_-]{43}$/;
const UNKNOWN = "0193b7f2-6c1e-7a3b-8c4d-000000000fff";

let start: number;
let now: number;
let token: string;
const app = createApp({ clock: { now: () => now } });

async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(
    `${API_BASE}${path}`,
    {
      method,
      headers: apiHeaders(token),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
  const text = await res.text();
  const json: unknown = text === "" ? undefined : JSON.parse(text);
  return { status: res.status, text, json, headers: res.headers };
}

async function newApp(name = "scripts"): Promise<AppSummary> {
  const res = await call("POST", "/api/apps", { name });
  expect(res.status).toBe(201);
  return res.json as AppSummary;
}
async function newKey(appId: string, body: object = {}): Promise<KeyView & { key: string }> {
  const res = await call("POST", `/api/apps/${appId}/keys`, { name: "laptop", ...body });
  expect(res.status, res.text).toBe(201);
  return res.json as KeyView & { key: string };
}
const listApps = async () =>
  ((await call("GET", "/api/apps")).json as { items: AppSummary[] }).items;
const listKeys = async (appId: string) =>
  ((await call("GET", `/api/apps/${appId}/keys`)).json as { items: KeyView[] }).items;
const audited = async () =>
  (await new AuditRepository(db()).list(50)).filter((r) => /^(app|key)\./.test(r.action)).reverse();

async function expectError(
  promise: Promise<{ status: number; json: unknown }>,
  status: number,
  code: string,
  label?: string,
) {
  const { status: actual, json } = await promise;
  expect({ status: actual, json }, label).toMatchObject({ status, json: { error: { code } } });
}

beforeEach(async () => {
  await resetAuthTables();
  await resetServingTables();
  await addAdmin();
  token = await newSession(true);
  start = Date.now();
  now = start;
  await db().insert(models).values({ name: "qwen3:1.7b", installed: true, updatedAt: now });
  await db()
    .insert(modelAliases)
    .values({ alias: "chat-default", modelName: "qwen3:1.7b", updatedAt: now });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("API key format", () => {
  it("generates distinct well-formed keys whose id parses back", () => {
    const made = Array.from({ length: 200 }, () => generateApiKey((n) => webCrypto.randomBytes(n)));
    for (const { key, keyId, last4 } of made) {
      expect(key).toMatch(KEY_FORMAT);
      expect(apiKeyId(key)).toBe(keyId);
      expect(key.endsWith(last4)).toBe(true);
    }
    expect(new Set(made.map((m) => m.key)).size).toBe(200);
  });

  it("maps every byte to the alphabet and splits on fixed lengths", () => {
    const { key, keyId } = generateApiKey((n) => new Uint8Array(n).fill(255));
    expect(keyId).toBe("ZZZZZZZZZZZZ");
    expect(key).toBe(`llmh_ZZZZZZZZZZZZ_${"_".repeat(42)}8`);
    expect(apiKeyId(key)).toBe(keyId);
  });

  it("refuses anything else", () => {
    const { key } = generateApiKey((n) => webCrypto.randomBytes(n));
    const bad = ["", "llmh_", key.slice(0, -1), `${key}a`, ` ${key}`, `${key}\n`];
    bad.push(key.replace("llmh_", "sk_"), key.replace(/_.{12}_/, "_ILOUILOUILOU_"));
    for (const text of bad) expect(apiKeyId(text), JSON.stringify(text)).toBeUndefined();
  });
});

describe("applications", () => {
  it("creates, reads, edits and lists by name", async () => {
    const created = await call("POST", "/api/apps", { name: "  scripts ", description: " " });
    expect(created.status).toBe(201);
    const scripts = created.json as AppSummary;
    expect(scripts).toEqual({
      id: scripts.id,
      name: "scripts",
      description: null,
      createdAt: now,
      updatedAt: now,
      keyCount: 0,
      activeKeyCount: 0,
      lastUsedAt: null,
    });
    await newApp("bot");
    expect((await listApps()).map((a) => a.name)).toEqual(["bot", "scripts"]);
    expect((await call("GET", `/api/apps/${scripts.id}`)).json).toEqual(scripts);

    now += 5;
    const path = `/api/apps/${scripts.id}`;
    expect((await call("PATCH", path, { description: "Cron jobs" })).json).toMatchObject({
      name: "scripts",
      description: "Cron jobs",
      updatedAt: now,
    });
    expect((await call("PATCH", path, { description: null })).json).toMatchObject({
      description: null,
    });
    now += 5;
    // No change: nothing written or audited.
    expect((await call("PATCH", path, { name: "scripts" })).json).toMatchObject({
      updatedAt: now - 5,
    });
    expect((await audited()).map((r) => [r.action, r.details])).toEqual([
      ["app.create", null],
      ["app.create", null],
      ["app.update", { fields: "description" }],
      ["app.update", { fields: "description" }],
    ]);
  });

  it("refuses duplicate names, bad bodies and unknown ids", async () => {
    const { id } = await newApp();
    await newApp("bot");
    await expectError(call("POST", "/api/apps", { name: "scripts" }), 409, "conflict");
    await expectError(call("PATCH", `/api/apps/${id}`, { name: "bot" }), 409, "conflict");
    for (const body of [
      {},
      { name: "" },
      { name: "   " },
      { name: "x".repeat(65) },
      { name: "a", description: "x".repeat(501) },
      { name: "a", updatedAt: 1 },
    ]) {
      await expectError(
        call("POST", "/api/apps", body),
        400,
        "validation_failed",
        JSON.stringify(body),
      );
    }
    await expectError(call("PATCH", `/api/apps/${id}`, {}), 400, "validation_failed");
    await expectError(call("GET", `/api/apps/${UNKNOWN}`), 404, "not_found");
    await expectError(call("GET", `/api/apps/${UNKNOWN}/keys`), 404, "not_found");
    await expectError(call("DELETE", `/api/apps/${UNKNOWN}`), 404, "not_found");
    await expectError(call("GET", "/api/apps/not-an-id"), 400, "validation_failed");
    expect(await listApps()).toHaveLength(2);
  });

  it("counts keys and last use with one query", async () => {
    const a = await newApp("a");
    await newApp("b");
    const active = await newKey(a.id);
    const expired = await newKey(a.id, { expiresAt: now + 10 });
    const revoked = await newKey(a.id);
    await call("POST", `/api/keys/${revoked.id}/revoke`);
    await db().update(apiKeys).set({ lastUsedAt: 111 }).where(eq(apiKeys.id, active.id));
    await db().update(apiKeys).set({ lastUsedAt: 222 }).where(eq(apiKeys.id, expired.id));
    now += 10;
    const prepare = vi.spyOn(env.DB, "prepare");
    const items = await listApps();
    const queries = prepare.mock.calls.filter(([sql]) => sql.includes("applications"));
    expect(queries).toHaveLength(1);
    expect(items).toMatchObject([
      { name: "a", keyCount: 3, activeKeyCount: 1, lastUsedAt: 222 },
      { name: "b", keyCount: 0, activeKeyCount: 0, lastUsedAt: null },
    ]);
  });

  it("deletes one with its keys and totals, and nothing of another", async () => {
    const { id } = await newApp();
    const other = await newKey((await newApp("other")).id);
    const revoked = await newKey(id);
    const expired = await newKey(id, { expiresAt: now + 5 });
    await call("POST", `/api/keys/${revoked.id}/revoke`);
    await db()
      .insert(keyUsageMonthly)
      .values(
        [revoked, expired, other].map((k) => ({
          apiKeyId: k.id,
          month: "2026-12",
          requests: 1,
          tokens: 9,
        })),
      );
    now += 5;
    const res = await call("DELETE", `/api/apps/${id}`);
    expect([res.status, res.text]).toEqual([204, ""]);
    expect((await listApps()).map((a) => a.name)).toEqual(["other"]);
    expect((await db().select().from(apiKeys)).map((k) => k.id)).toEqual([other.id]);
    expect((await db().select().from(keyUsageMonthly)).map((u) => u.apiKeyId)).toEqual([other.id]);
    expect((await audited()).at(-1)).toMatchObject({
      action: "app.delete",
      targetType: "app",
      targetId: id,
      details: { name: "scripts", keys: 2 },
    });
    await expectError(call("DELETE", `/api/apps/${id}`), 404, "not_found");
    await expectError(call("POST", `/api/apps/${id}/keys`, { name: "k" }), 404, "not_found");
    expect((await newApp("scripts")).id).not.toBe(id); // the name is free again
  });

  it("refuses to delete one with an active key, and changes nothing", async () => {
    const { id } = await newApp();
    const revoked = await newKey(id);
    await call("POST", `/api/keys/${revoked.id}/revoke`);
    const active = await newKey(id, { expiresAt: now + 1 });
    await expectError(call("DELETE", `/api/apps/${id}`), 409, "conflict");
    expect(await listKeys(id)).toHaveLength(2);
    expect((await audited()).map((r) => r.action)).not.toContain("app.delete");
    await call("POST", `/api/keys/${active.id}/revoke`);
    expect((await call("DELETE", `/api/apps/${id}`)).status).toBe(204);
  });

  it("checks for an active key again while deleting", async () => {
    const { id } = await newApp();
    const revoked = await newKey(id);
    await call("POST", `/api/keys/${revoked.id}/revoke`);
    await db()
      .insert(keyUsageMonthly)
      .values({ apiKeyId: revoked.id, month: "2026-12", requests: 1, tokens: 9 });
    // A key made between the service's check and the delete.
    const repository = new ApplicationRepository(db());
    vi.spyOn(ApplicationRepository.prototype, "find").mockImplementationOnce(async (...args) => {
      const app = await repository.find(...args);
      await newKey(id);
      return app;
    });
    await expectError(call("DELETE", `/api/apps/${id}`), 409, "conflict");
    expect(await listKeys(id)).toHaveLength(2);
    expect(await db().select().from(keyUsageMonthly)).toHaveLength(1);
  });

  it("deletes once when asked twice at the same time", async () => {
    const { id } = await newApp();
    const path = `/api/apps/${id}`;
    const results = await Promise.all([call("DELETE", path), call("DELETE", path)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 404]);
    expect((await audited()).filter((r) => r.action === "app.delete")).toHaveLength(1);
  });

  it("answers 404 for a key whose application is deleted meanwhile", async () => {
    const { id } = await newApp();
    const repository = new ApplicationRepository(db());
    vi.spyOn(ApplicationRepository.prototype, "find").mockImplementationOnce(async (...args) => {
      const app = await repository.find(...args);
      await db().delete(applications).where(eq(applications.id, id));
      return app;
    });
    await expectError(call("POST", `/api/apps/${id}/keys`, { name: "k" }), 404, "not_found");
    expect((await audited()).map((r) => r.action)).not.toContain("key.create");
  });
});

describe("API keys", () => {
  it("returns the full key once, with the defaults, and stores its HMAC", async () => {
    const { id: appId } = await newApp();
    const res = await call("POST", `/api/apps/${appId}/keys`, { name: "laptop" });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { key, ...meta } = res.json as KeyView & { key: string };
    expect(key).toMatch(KEY_FORMAT);
    expect(meta).toEqual({
      id: meta.id,
      appId,
      name: "laptop",
      keyId: apiKeyId(key),
      last4: key.slice(-4),
      allowedModels: null,
      rpmLimit: 20,
      monthlyTokenQuota: null,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
      status: "active",
    });
    expect(await listKeys(appId)).toEqual([{ ...meta, monthRequests: 0, monthTokens: 0 }]);
    const [stored] = await db().select().from(apiKeys);
    expect(stored?.secretHmac).toBe(await webCrypto.hmacSha256(env.API_KEY_PEPPER, key));
  });

  it("lists what each key has used this month (UTC), like the quota", async () => {
    const { id: appId } = await newApp();
    const used = await newKey(appId, { name: "used" });
    const idle = await newKey(appId, { name: "idle" });
    const usage = (month: string, requests: number, tokens: number) =>
      db().insert(keyUsageMonthly).values({ apiKeyId: used.id, month, requests, tokens });
    await usage("2026-11", 9, 900);
    await usage("2026-12", 2, 58);
    const months = async () =>
      Object.fromEntries(
        ((await listKeys(appId)) as KeyListItem[]).map((k) => [
          k.id,
          [k.monthRequests, k.monthTokens],
        ]),
      );
    now = Date.UTC(2026, 11, 1) - 1;
    expect(await months()).toEqual({ [used.id]: [9, 900], [idle.id]: [0, 0] });
    now += 1;
    expect(await months()).toEqual({ [used.id]: [2, 58], [idle.id]: [0, 0] });
  });

  it("never shows the key or its HMAC in logs, audit rows, tables or other responses", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const { id: appId } = await newApp();
    const { key, id } = await newKey(appId);
    const secret = key.slice("llmh_".length + 13);
    const responses = [
      await call("GET", "/api/apps"),
      await call("GET", `/api/apps/${appId}/keys`),
      await call("PATCH", `/api/keys/${id}`, { name: "renamed" }),
      await call("POST", `/api/keys/${id}/revoke`),
    ].map((r) => r.text);
    const [stored] = await db().select().from(apiKeys);
    const hmac = stored?.secretHmac ?? "";
    expect(hmac).toHaveLength(43);
    const audit = JSON.stringify(await audited());

    expect(lines.length).toBeGreaterThan(0);
    for (const text of [...lines, ...responses, audit]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(hmac);
    }
    expect(JSON.stringify([stored, await db().select().from(applications)])).not.toContain(secret);
  });

  it("takes every setting, and edits each of them", async () => {
    const { id: appId } = await newApp();
    const settings = {
      allowedModels: ["chat-default", "qwen3:1.7b", "chat-default"],
      rpmLimit: 1000,
      monthlyTokenQuota: 1_000_000_000,
      expiresAt: now + 1000,
    };
    const key = await newKey(appId, settings);
    expect(key).toMatchObject({ ...settings, allowedModels: ["chat-default", "qwen3:1.7b"] });

    const patch = {
      name: "server",
      allowedModels: null,
      rpmLimit: 1,
      monthlyTokenQuota: null,
      expiresAt: null,
    };
    const path = `/api/keys/${key.id}`;
    expect((await call("PATCH", path, patch)).json).toMatchObject({ ...patch, status: "active" });
    await call("PATCH", path, patch); // no change: not audited
    await call("PATCH", path, { rpmLimit: 5 });
    expect((await listKeys(appId))[0]).toMatchObject({ name: "server", rpmLimit: 5 });
    const { keyId } = key;
    expect((await audited()).filter((r) => r.targetType === "api_key")).toMatchObject([
      { action: "key.create", targetId: key.id, details: { appId, keyId }, ip: "203.0.113.9" },
      {
        action: "key.update",
        details: { keyId, fields: "name,allowedModels,rpmLimit,monthlyTokenQuota,expiresAt" },
      },
      { action: "key.update", details: { keyId, fields: "rpmLimit" } },
    ]);
  });

  it("refuses bad settings on create and edit", async () => {
    const { id: appId } = await newApp();
    const key = await newKey(appId);
    const bad: object[] = [
      { name: "" },
      { name: "x".repeat(65) },
      { allowedModels: [] },
      { allowedModels: ["nope:1b"] },
      { allowedModels: Array.from({ length: 51 }, (_, i) => `m${String(i)}`) },
      { rpmLimit: 0 },
      { rpmLimit: 1001 },
      { rpmLimit: 1.5 },
      { rpmLimit: null },
      { monthlyTokenQuota: 0 },
      { monthlyTokenQuota: 1_000_000_001 },
      { expiresAt: now },
      { expiresAt: "tomorrow" },
      { secretHmac: "x" },
      { revokedAt: null },
    ];
    for (const body of bad) {
      const label = JSON.stringify(body);
      const create = call("POST", `/api/apps/${appId}/keys`, { name: "k", ...body });
      await expectError(create, 400, "validation_failed", label);
      await expectError(
        call("PATCH", `/api/keys/${key.id}`, body),
        400,
        "validation_failed",
        label,
      );
    }
    await expectError(call("PATCH", `/api/keys/${key.id}`, {}), 400, "validation_failed");
    expect(await listKeys(appId)).toHaveLength(1);
  });

  it("keeps an entry whose alias was deleted, but does not take it for another key", async () => {
    const { id: appId } = await newApp();
    const key = await newKey(appId, { allowedModels: ["chat-default"] });
    const other = await newKey(appId);
    await db().delete(modelAliases);
    const allowlist = { allowedModels: ["chat-default", "qwen3:1.7b"] };
    expect((await call("PATCH", `/api/keys/${key.id}`, allowlist)).status).toBe(200);
    await expectError(call("PATCH", `/api/keys/${other.id}`, allowlist), 400, "validation_failed");
  });

  it("shows expiry, and lets an expired key be extended", async () => {
    const { id: appId } = await newApp();
    const key = await newKey(appId, { expiresAt: now + 10 });
    now += 9;
    expect((await listKeys(appId))[0]?.status).toBe("active");
    now += 1;
    expect((await listKeys(appId))[0]?.status).toBe("expired");
    const extended = await call("PATCH", `/api/keys/${key.id}`, { expiresAt: now + 10 });
    expect(extended.json).toMatchObject({ status: "active" });
  });

  it("revokes once and for good", async () => {
    const { id: appId } = await newApp();
    const key = await newKey(appId);
    const path = `/api/keys/${key.id}`;
    expect((await call("POST", `${path}/revoke`)).json).toMatchObject({
      status: "revoked",
      revokedAt: start,
    });
    now += 5;
    expect((await call("POST", `${path}/revoke`)).json).toMatchObject({ revokedAt: start });
    expect((await audited()).filter((r) => r.action === "key.revoke")).toHaveLength(1);
    await expectError(call("PATCH", path, { name: "again" }), 409, "conflict");
    await expectError(call("PATCH", `/api/keys/${UNKNOWN}`, { name: "x" }), 404, "not_found");
    await expectError(call("POST", `/api/keys/${UNKNOWN}/revoke`), 404, "not_found");
  });

  it("reads a damaged allowlist as nothing allowed, not everything", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { id: appId } = await newApp();
    const { id } = await newKey(appId);
    await env.DB.prepare(`UPDATE api_keys SET allowed_models = '{"a":1}'`).run();
    expect((await new ApiKeyRepository(db()).find(id))?.allowedModels).toEqual([]);
  });
});

describe("API_KEY_PEPPER in the env schema", () => {
  it.each([
    ["missing", undefined],
    ["too short", "c2hvcnQ="],
    ["not base64", "!".repeat(44)],
  ])("is refused when %s", (_label, value) => {
    const candidate: Record<string, unknown> = { ...env, API_KEY_PEPPER: value };
    expect(() => parseEnv(candidate)).toThrow(/API_KEY_PEPPER/);
  });
});
