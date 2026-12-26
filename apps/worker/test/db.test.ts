import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  apiKeys,
  applications,
  conversations,
  keyUsageMonthly,
  messages,
  modelAliases,
  models,
  presets,
  recoveryCodes,
  requestLogs,
} from "../src/db/schema.js";
import { AppError } from "../src/errors.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { AdminRepository } from "../src/repositories/admin.js";
import { AuditRepository } from "../src/repositories/audit.js";
import { LoginAttemptRepository } from "../src/repositories/login-attempts.js";
import { SessionRepository, USER_AGENT_MAX } from "../src/repositories/sessions.js";
import { db, resetAuthTables, resetChatTables, resetServingTables } from "./db-helpers.js";

const NOW = 1_800_000_000_000;
const id = (n: number) => `0193b7f2-6c1e-7a3b-8c4d-${String(n).padStart(12, "0")}`;
const admin = { id: id(1), username: "owner", passwordHash: "pbkdf2-sha256$1$a$b", now: NOW };

beforeEach(resetAuthTables);
beforeEach(resetServingTables);
beforeEach(resetChatTables);

describe("migrations", () => {
  it("create exactly the tables and indexes of DATA_MODEL", async () => {
    const { results } = await env.DB.prepare(
      "SELECT type, name FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
    ).all<{ type: string; name: string }>();
    expect(results.map((r) => `${r.type}:${r.name}`)).toEqual([
      "index:admin_user_username_unique",
      "index:api_keys_app_id_idx",
      "index:api_keys_key_id_unique",
      "index:applications_name_unique",
      "index:audit_log_at_idx",
      "index:conversations_updated_at_idx",
      "index:login_attempts_at_idx",
      "index:login_attempts_ip_at_idx",
      "index:messages_conversation_id_id_idx",
      "index:presets_name_unique",
      "index:request_logs_app_id_at_idx",
      "index:request_logs_at_idx",
      "index:request_logs_model_at_idx",
      "index:request_logs_status_at_idx",
      "index:sessions_expires_at_idx",
      "table:admin_user",
      "table:api_keys",
      "table:applications",
      "table:audit_log",
      "table:conversations",
      "table:key_usage_monthly",
      "table:login_attempts",
      "table:messages",
      "table:model_aliases",
      "table:models",
      "table:presets",
      "table:recovery_codes",
      "table:request_logs",
      "table:sessions",
    ]);
  });
});

describe("AdminRepository", () => {
  it("creates the admin and reads it back with booleans", async () => {
    const repo = new AdminRepository(db());
    const created = await repo.create(admin);
    expect(created).toEqual({
      id: admin.id,
      username: "owner",
      passwordHash: admin.passwordHash,
      totpSecretEnc: null,
      totpEnabled: false,
      totpLastCounter: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(await repo.findByUsername("owner")).toEqual(created);
    expect(await repo.get()).toEqual(created);
    expect(await repo.findByUsername("someone")).toBeUndefined();
  });

  it("refuses a second admin", async () => {
    const repo = new AdminRepository(db());
    await repo.create(admin);
    const error = await repo
      .create({ ...admin, id: id(2), username: "other" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: "conflict", httpStatus: 409 });
  });

  it("lets only one of two parallel creates win", async () => {
    const repo = new AdminRepository(db());
    const results = await Promise.allSettled([
      repo.create(admin),
      repo.create({ ...admin, id: id(2), username: "other" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const { n } = (await env.DB.prepare("SELECT count(*) AS n FROM admin_user").first<{
      n: number;
    }>()) ?? { n: -1 };
    expect(n).toBe(1);
  });

  it("stores TOTP state and refuses a replayed or older counter", async () => {
    const repo = new AdminRepository(db());
    await repo.create(admin);
    expect(await repo.setTotpSecret(admin.id, "iv.ct", NOW + 1)).toBe(true);
    expect(await repo.get()).toMatchObject({ totpSecretEnc: "iv.ct", totpEnabled: false });
    expect(await repo.enableTotp(admin.id, "iv.older", 100, NOW + 2)).toBe(false);
    expect(await repo.get()).toMatchObject({ totpEnabled: false, totpLastCounter: null });
    expect(await repo.enableTotp(admin.id, "iv.ct", 100, NOW + 2)).toBe(true);
    expect(await repo.enableTotp(admin.id, "iv.ct", 101, NOW + 2)).toBe(false);
    expect(await repo.setTotpSecret(admin.id, "iv.other", NOW + 2)).toBe(false);
    expect(await repo.get()).toMatchObject({
      totpSecretEnc: "iv.ct",
      totpEnabled: true,
      totpLastCounter: 100,
    });
    expect(await repo.advanceTotpCounter(admin.id, 100, NOW + 3)).toBe(false);
    expect(await repo.advanceTotpCounter(admin.id, 99, NOW + 3)).toBe(false);
    expect(await repo.advanceTotpCounter(admin.id, 101, NOW + 3)).toBe(true);
    const [old, next] = [admin.passwordHash, "pbkdf2-sha256$2$c$d"];
    expect(await repo.replacePasswordHash(admin.id, old, next, NOW + 4)).toBe(true);
    expect(await repo.replacePasswordHash(admin.id, old, "LATE", NOW + 5)).toBe(false);
    expect(await repo.get()).toMatchObject({
      passwordHash: "pbkdf2-sha256$2$c$d",
      totpLastCounter: 101,
      updatedAt: NOW + 4,
    });
  });
});

describe("SessionRepository", () => {
  const session = (idHash: string, extra: object = {}) => ({
    idHash,
    userId: admin.id,
    createdAt: NOW,
    expiresAt: NOW + 7 * 86_400_000,
    lastSeenAt: NOW,
    mfaPassed: false,
    ip: "203.0.113.7",
    userAgent: "curl/8",
    ...extra,
  });

  beforeEach(async () => {
    await new AdminRepository(db()).create(admin);
  });

  it("creates, finds, touches, passes MFA and deletes", async () => {
    const repo = new SessionRepository(db());
    await repo.create(session("h1", { userAgent: "x".repeat(400) }));
    const found = await repo.findByIdHash("h1");
    expect(found).toMatchObject({ mfaPassed: false, lastSeenAt: NOW });
    expect(found?.userAgent).toHaveLength(USER_AGENT_MAX);
    await repo.touch("h1", NOW + 60_000);
    await repo.setMfaPassed("h1");
    expect(await repo.findByIdHash("h1")).toMatchObject({
      mfaPassed: true,
      lastSeenAt: NOW + 60_000,
    });
    await repo.delete("h1");
    expect(await repo.findByIdHash("h1")).toBeUndefined();
  });

  it("deletes the other sessions only", async () => {
    const repo = new SessionRepository(db());
    for (const h of ["a", "b", "c"]) await repo.create(session(h));
    expect(await repo.deleteOthers(admin.id, "b")).toBe(2);
    expect(await repo.findByIdHash("b")).toBeDefined();
    expect(await repo.findByIdHash("a")).toBeUndefined();
  });

  it("gives a session another token once, or replaces all in one step", async () => {
    const repo = new SessionRepository(db());
    for (const h of ["a", "b"]) await repo.create(session(h));
    const passed = session("a2", { mfaPassed: true });
    expect(await repo.replace("a", passed)).toBe(true);
    expect(await repo.replace("a", session("a3"))).toBe(false);
    expect(await repo.findByIdHash("a")).toBeUndefined();
    expect(await repo.findByIdHash("a2")).toEqual(passed);
    expect(await repo.findByIdHash("a3")).toBeUndefined();
    expect(await repo.replaceAll(session("c"))).toBe(2);
    expect(await repo.findByIdHash("a2")).toBeUndefined();
    expect(await repo.findByIdHash("c")).toBeDefined();
  });

  it("deletes sessions past absolute or idle expiry", async () => {
    const repo = new SessionRepository(db());
    await repo.create(session("fresh"));
    await repo.create(session("absolute", { expiresAt: NOW - 1 }));
    await repo.create(session("idle", { lastSeenAt: NOW - 25 * 3_600_000 }));
    expect(await repo.deleteExpired(NOW, NOW - 24 * 3_600_000)).toBe(2);
    expect(await repo.findByIdHash("fresh")).toBeDefined();
  });

  it("cascades the admin's deletion to sessions and recovery codes", async () => {
    await new SessionRepository(db()).create(session("h1"));
    await db()
      .insert(recoveryCodes)
      .values({ id: id(9), userId: admin.id, codeHash: "c" });
    await env.DB.prepare("DELETE FROM admin_user").run();
    const counts = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM sessions) AS s, (SELECT count(*) FROM recovery_codes) AS r",
    ).first<{ s: number; r: number }>();
    expect(counts).toEqual({ s: 0, r: 0 });
  });

  it("refuses a session for an unknown user", async () => {
    await expect(
      new SessionRepository(db()).create(session("h1", { userId: id(42) })),
    ).rejects.toThrow();
  });
});

describe("LoginAttemptRepository", () => {
  const windowMs = 1000;
  const attempt = (n: number, source: string, at = NOW) =>
    ({ id: id(n), source, at, stage: "password" }) as const;

  it("counts one source, or all strangers at one stage, within the window", async () => {
    const repo = new LoginAttemptRepository(db());
    const add = (n: number, source: string, at: number) => repo.begin(attempt(n, source, at), []);
    await add(1, "a", NOW - windowMs); // just too old
    await add(2, "a", NOW - 300);
    await add(3, "b", NOW - 200);
    await add(4, "browser:x", NOW - 100);
    await repo.begin({ ...attempt(5, "a", NOW - 50), stage: "totp" }, []);
    const until = (limit: Parameters<typeof repo.reachedUntil>[0]) => repo.reachedUntil(limit, NOW);

    expect(await until({ source: "a", max: 2, windowMs })).toBe(NOW - 300 + windowMs);
    expect(await until({ source: "a", max: 3, windowMs })).toBeUndefined();
    expect(await until({ strangersAt: "password", max: 2, windowMs })).toBe(NOW - 300 + windowMs);
    expect(await until({ strangersAt: "password", max: 3, windowMs })).toBeUndefined();
    await repo.succeeded(id(2));
    expect(await until({ source: "a", max: 2, windowMs })).toBeUndefined();
  });

  it("lets no more attempts in than the limits, also at the same moment", async () => {
    const repo = new LoginAttemptRepository(db());
    const limits = [
      { source: "a", max: 5, windowMs },
      { strangersAt: "password", max: 7, windowMs },
    ] as const;
    const at = (source: string, first: number) =>
      Array.from({ length: 20 }, (_, i) =>
        repo.begin(attempt(first + i, source), [{ ...limits[0], source }, limits[1]]),
      );
    expect((await Promise.all(at("a", 100))).filter(Boolean)).toHaveLength(5);
    expect((await Promise.all(at("b", 200))).filter(Boolean)).toHaveLength(2);
    const { n } = (await env.DB.prepare("SELECT count(*) AS n FROM login_attempts").first<{
      n: number;
    }>()) ?? { n: 0 };
    expect(n).toBe(7); // refused ones are not written
  });
});

describe("AuditRepository", () => {
  it("writes and lists newest first, paging back with a cursor", async () => {
    const repo = new AuditRepository(db());
    await repo.write({ id: id(1), at: NOW, action: "auth.login", ip: "a" });
    await repo.write({
      id: id(2),
      at: NOW + 1,
      action: "key.revoke",
      targetType: "api_key",
      targetId: id(7),
      details: { prefix: "lh_ab", count: 1, ok: true, none: null },
    });
    const all = await repo.list(10);
    expect(all.map((r) => r.action)).toEqual(["key.revoke", "auth.login"]);
    expect(all[0]).toEqual({
      id: id(2),
      at: NOW + 1,
      action: "key.revoke",
      targetType: "api_key",
      targetId: id(7),
      details: { prefix: "lh_ab", count: 1, ok: true, none: null },
      ip: null,
    });
    expect((await repo.list(10, { at: NOW + 1, id: id(2) })).map((r) => r.id)).toEqual([id(1)]);
  });

  it("refuses nested details on write and drops bad stored details on read", async () => {
    const repo = new AuditRepository(db());
    await expect(
      repo.write({
        id: id(1),
        at: NOW,
        action: "auth.login",
        details: { nested: { a: 1 } } as unknown as Record<string, string>,
      }),
    ).rejects.toThrow();
    await env.DB.prepare(
      "INSERT INTO audit_log (id, at, action, details) VALUES (?, ?, 'y', '[1,2]')",
    )
      .bind(id(2), NOW)
      .run();
    expect(await repo.list(1)).toMatchObject([{ action: "y", details: null }]);
  });
});

/** Drizzle wraps the D1 error; SQLite's own message is in the cause chain. */
async function sqliteError(query: PromiseLike<unknown>): Promise<string> {
  let error: unknown;
  try {
    await query;
  } catch (e) {
    error = e;
  }
  const messages: string[] = [];
  while (error instanceof Error) {
    messages.push(error.message);
    error = error.cause;
  }
  return messages.join(" | ");
}

describe("applications and api_keys", () => {
  const app = { id: id(1), name: "scripts", createdAt: NOW, updatedAt: NOW };
  const key = {
    id: id(2),
    appId: app.id,
    name: "laptop",
    keyId: "ABCDEFGH1234",
    secretHmac: "hmac",
    last4: "wxyz",
    createdAt: NOW,
  };

  it("fills the documented defaults", async () => {
    await db().insert(applications).values(app);
    await db().insert(apiKeys).values(key);
    expect(await db().select().from(applications)).toEqual([{ ...app, description: null }]);
    expect(await db().select().from(apiKeys)).toEqual([
      {
        ...key,
        allowedModels: null,
        rpmLimit: 20,
        monthlyTokenQuota: null,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      },
    ]);
  });

  it("stores the allowlist as JSON, and null as SQL NULL (no limit)", async () => {
    await db().insert(applications).values(app);
    await db()
      .insert(apiKeys)
      .values([
        { ...key, allowedModels: ["chat-default", "qwen3:1.7b"] },
        { ...key, id: id(3), keyId: "ABCDEFGH5678", allowedModels: null },
      ]);
    const { results } = await env.DB.prepare(
      "SELECT allowed_models AS a FROM api_keys ORDER BY id",
    ).all<{ a: string | null }>();
    expect(results.map((r) => r.a)).toEqual(['["chat-default","qwen3:1.7b"]', null]);
    const [row] = await db().select().from(apiKeys).where(eq(apiKeys.id, key.id));
    expect(row?.allowedModels).toEqual(["chat-default", "qwen3:1.7b"]);
  });

  it("refuses duplicate app names and key ids, and a key without an app", async () => {
    await db().insert(applications).values(app);
    await db().insert(apiKeys).values(key);
    expect(
      await sqliteError(
        db()
          .insert(applications)
          .values({ ...app, id: id(5) }),
      ),
    ).toContain("UNIQUE constraint failed: applications.name");
    expect(
      await sqliteError(
        db()
          .insert(apiKeys)
          .values({ ...key, id: id(6) }),
      ),
    ).toContain("UNIQUE constraint failed: api_keys.key_id");
    expect(
      await sqliteError(
        db()
          .insert(apiKeys)
          .values({ ...key, id: id(7), keyId: "OTHER", appId: id(42) }),
      ),
    ).toContain("FOREIGN KEY constraint failed");
  });

  it("keeps one usage row per key and month and adds to it", async () => {
    await db().insert(applications).values(app);
    await db().insert(apiKeys).values(key);
    const add = (month: string, tokens: number) =>
      db()
        .insert(keyUsageMonthly)
        .values({ apiKeyId: key.id, month, requests: 1, tokens })
        .onConflictDoUpdate({
          target: [keyUsageMonthly.apiKeyId, keyUsageMonthly.month],
          set: {
            requests: sql`${keyUsageMonthly.requests} + 1`,
            tokens: sql`${keyUsageMonthly.tokens} + ${tokens}`,
          },
        });
    await add("2026-12", 100);
    await add("2026-12", 50);
    await add("2027-01", 7);
    expect(await db().select().from(keyUsageMonthly).orderBy(keyUsageMonthly.month)).toEqual([
      { apiKeyId: key.id, month: "2026-12", requests: 2, tokens: 150 },
      { apiKeyId: key.id, month: "2027-01", requests: 1, tokens: 7 },
    ]);
  });
});

describe("models and model_aliases", () => {
  const model = { name: "qwen3:1.7b", installed: true, updatedAt: NOW };

  it("hides a new model and fills the other defaults", async () => {
    await db().insert(models).values(model);
    expect(await db().select().from(models)).toEqual([
      {
        ...model,
        exposed: false,
        displayName: null,
        family: null,
        parameterSize: null,
        quantization: null,
        sizeBytes: null,
        contextLength: 4096,
        maxOutputTokens: 1024,
        defaultParams: {},
        systemPrompt: null,
        capabilities: null,
        lastSeenAt: null,
      },
    ]);
  });

  it("refuses an alias for an unknown model and deleting an aliased model", async () => {
    const alias = { alias: "chat-default", modelName: model.name, updatedAt: NOW };
    expect(await sqliteError(db().insert(modelAliases).values(alias))).toContain(
      "FOREIGN KEY constraint failed",
    );
    await db().insert(models).values(model);
    await db().insert(modelAliases).values(alias);
    const remove = () => db().delete(models).where(eq(models.name, model.name));
    expect(await sqliteError(remove())).toContain("FOREIGN KEY constraint failed");
    await db().delete(modelAliases);
    await remove();
    expect(await db().select().from(models)).toEqual([]);
  });
});

describe("request_logs", () => {
  it("has exactly the documented columns, so none for content", async () => {
    const { results } = await env.DB.prepare("PRAGMA table_info(request_logs)").all<{
      name: string;
    }>();
    expect(results.map((c) => c.name)).toEqual([
      "id",
      "at",
      "source",
      "app_id",
      "api_key_id",
      "requested_model",
      "model",
      "stream",
      "status",
      "error_code",
      "http_status",
      "prompt_tokens",
      "completion_tokens",
      "queue_ms",
      "ttft_ms",
      "total_ms",
      "load_ms",
      "eval_ms",
      "tokens_per_sec",
    ]);
  });

  it("takes an unresolved model and ids of rows that do not exist", async () => {
    await db()
      .insert(requestLogs)
      .values({
        id: id(1),
        at: NOW,
        source: "api",
        appId: id(41),
        apiKeyId: id(42),
        requestedModel: "no-such-model",
        model: null,
        stream: true,
        status: "error",
        errorCode: "model_not_found",
        httpStatus: 404,
      });
    expect(await db().select().from(requestLogs)).toMatchObject([
      { model: null, requestedModel: "no-such-model", stream: true, tokensPerSec: null },
    ]);
  });
});

describe("presets, conversations and messages", () => {
  const stamps = { createdAt: NOW, updatedAt: NOW };
  const preset = { id: id(1), name: "Brief", model: "chat-default", ...stamps };
  const chat = { id: id(2), model: "chat-default", presetId: preset.id, ...stamps };
  const message = {
    id: id(3),
    conversationId: chat.id,
    role: "user",
    content: "Hello",
    status: "complete",
    createdAt: NOW,
  } as const;

  beforeEach(async () => {
    await db().insert(presets).values(preset);
    await db().insert(conversations).values(chat);
  });

  it("fill the documented defaults, without needing the model to exist", async () => {
    await db().insert(messages).values(message);
    expect(await db().select().from(presets)).toEqual([
      { ...preset, systemPrompt: null, params: {} },
    ]);
    expect(await db().select().from(conversations)).toEqual([
      { ...chat, title: "New chat", pinned: false },
    ]);
    expect(await db().select().from(messages)).toEqual([
      { ...message, reasoning: null, model: null, truncated: false, requestId: null },
    ]);
    // Drizzle sends the defaults itself; the database has the same ones.
    await env.DB.prepare(
      "INSERT INTO messages (id, conversation_id, role, content, status, created_at) VALUES (?, ?, 'user', '', 'complete', 1)",
    )
      .bind(id(4), chat.id)
      .run();
    const [, plain] = await db().select().from(messages).orderBy(messages.id);
    expect(plain?.truncated).toBe(false);
  });

  it("store a preset's parameters as JSON", async () => {
    const params = { temperature: 0.2, max_tokens: 200, think: true };
    await db().update(presets).set({ params });
    const row = await env.DB.prepare("SELECT params FROM presets").first<{ params: string }>();
    expect(row?.params).toBe(JSON.stringify(params));
    expect((await db().select().from(presets))[0]?.params).toEqual(params);
  });

  it("delete a chat's messages with it, and no others", async () => {
    const other = { ...chat, id: id(20) };
    await db().insert(conversations).values(other);
    await db()
      .insert(messages)
      .values([
        message,
        { ...message, id: id(4) },
        { ...message, id: id(5), conversationId: other.id },
      ]);
    await db().delete(conversations).where(eq(conversations.id, chat.id));
    expect((await db().select().from(messages)).map((m) => m.id)).toEqual([id(5)]);
    expect(await db().select().from(presets)).toHaveLength(1);
  });

  it("keep the chats of a deleted preset, without a preset", async () => {
    await db().delete(presets);
    expect(await db().select().from(conversations)).toMatchObject([
      { id: chat.id, presetId: null, updatedAt: NOW },
    ]);
  });

  it("refuse a second preset with the same name, and rows without their parent", async () => {
    const insert = (values: typeof preset) => sqliteError(db().insert(presets).values(values));
    expect(await insert({ ...preset, id: id(9) })).toContain(
      "UNIQUE constraint failed: presets.name",
    );
    const noChat = db()
      .insert(messages)
      .values({ ...message, conversationId: id(42) });
    expect(await sqliteError(noChat)).toContain("FOREIGN KEY constraint failed");
    const noPreset = db()
      .insert(conversations)
      .values({ ...chat, id: id(9), presetId: id(42) });
    expect(await sqliteError(noPreset)).toContain("FOREIGN KEY constraint failed");
  });

  it("read a chat in the order it was written, using the index", async () => {
    const ids = Array.from({ length: 10 }, () => uuidV7IdGen.newId());
    await db()
      .insert(messages)
      .values([...ids].reverse().map((messageId) => ({ ...message, id: messageId })));
    const query = db()
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.conversationId, chat.id))
      .orderBy(messages.id);
    expect((await query).map((m) => m.id)).toEqual(ids);
    const plan = await env.DB.prepare(
      "EXPLAIN QUERY PLAN SELECT * FROM messages WHERE conversation_id = ? ORDER BY id",
    )
      .bind(chat.id)
      .all<{ detail: string }>();
    expect(plan.results.map((step) => step.detail)).toEqual([
      "SEARCH messages USING INDEX messages_conversation_id_id_idx (conversation_id=?)",
    ]);
  });
});
