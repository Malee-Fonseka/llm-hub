import { index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ModelDefaultParams, PresetParams } from "../services/ports.js";

// D1 schema (DATA_MODEL.md). Conventions: UUIDv7 text ids, epoch-millisecond integer timestamps
// (`_at`), booleans as 0/1 integers, JSON as text checked with zod in the repositories.
// After a change: `pnpm db:generate`, review the SQL, `pnpm db:migrate:local`.

/** The single owner account. The insert path allows exactly one row (repositories/admin.ts). */
export const adminUser = sqliteTable("admin_user", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  /** `pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>` */
  passwordHash: text("password_hash").notNull(),
  /** AES-256-GCM `iv.ciphertext` (b64url), key = TOTP_ENC_KEY. */
  totpSecretEnc: text("totp_secret_enc"),
  totpEnabled: integer("totp_enabled", { mode: "boolean" }).notNull().default(false),
  /** Last accepted TOTP counter; rejects replay. */
  totpLastCounter: integer("totp_last_counter"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const recoveryCodes = sqliteTable("recovery_codes", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => adminUser.id, { onDelete: "cascade" }),
  /** SHA-256 of the code. */
  codeHash: text("code_hash").notNull(),
  usedAt: integer("used_at"),
});

export const sessions = sqliteTable(
  "sessions",
  {
    /** SHA-256 (b64url) of the cookie token; the token itself is never stored. */
    idHash: text("id_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => adminUser.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
    /** Absolute expiry: created + 7 days. */
    expiresAt: integer("expires_at").notNull(),
    /** Updated at most every 5 minutes; idle expiry 24 h. */
    lastSeenAt: integer("last_seen_at").notNull(),
    /** False after the password only: the session may reach the TOTP routes only. */
    mfaPassed: integer("mfa_passed", { mode: "boolean" }).notNull(),
    ip: text("ip"),
    /** Truncated to 256 characters. */
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_expires_at_idx").on(t.expiresAt)],
);

export const loginAttempts = sqliteTable(
  "login_attempts",
  {
    id: text("id").primaryKey(),
    ip: text("ip").notNull(),
    at: integer("at").notNull(),
    success: integer("success", { mode: "boolean" }).notNull(),
    stage: text("stage", { enum: ["password", "totp"] }).notNull(),
  },
  (t) => [
    index("login_attempts_ip_at_idx").on(t.ip, t.at),
    index("login_attempts_at_idx").on(t.at),
  ],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    at: integer("at").notNull(),
    /** e.g. `auth.login`, `key.revoke`, `node.connected`. */
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    /** JSON object, never secrets; checked with zod in repositories/audit.ts. */
    details: text("details", { mode: "json" }).$type<Record<string, unknown>>(),
    ip: text("ip"),
  },
  (t) => [index("audit_log_at_idx").on(t.at)],
);

// Applications and API keys. The foreign keys have no cascade: deleting an application deletes its
// keys and their totals itself, and only without an active key (ADR-019).

export const applications = sqliteTable("applications", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    appId: text("app_id")
      .notNull()
      .references(() => applications.id),
    /** Label, e.g. "laptop script". */
    name: text("name").notNull(),
    /** Public 12-character lookup id embedded in the key (SECURITY §5). */
    keyId: text("key_id").notNull().unique(),
    /** HMAC-SHA256(API_KEY_PEPPER, full key), b64url; the key itself is never stored. */
    secretHmac: text("secret_hmac").notNull(),
    /** For display only. */
    last4: text("last4").notNull(),
    /** Model names or aliases; null = all exposed models. */
    allowedModels: text("allowed_models", { mode: "json" }).$type<readonly string[]>(),
    /** Requests per minute, enforced in NodeHub. */
    rpmLimit: integer("rpm_limit").notNull().default(20),
    /** Prompt + completion tokens; null = unlimited. */
    monthlyTokenQuota: integer("monthly_token_quota"),
    expiresAt: integer("expires_at"),
    revokedAt: integer("revoked_at"),
    /** Updated at most once per minute per key. */
    lastUsedAt: integer("last_used_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("api_keys_app_id_idx").on(t.appId)],
);

export const keyUsageMonthly = sqliteTable(
  "key_usage_monthly",
  {
    apiKeyId: text("api_key_id")
      .notNull()
      .references(() => apiKeys.id),
    /** `YYYY-MM` (UTC). */
    month: text("month").notNull(),
    requests: integer("requests").notNull(),
    /** Prompt + completion. */
    tokens: integer("tokens").notNull(),
  },
  (t) => [primaryKey({ columns: [t.apiKeyId, t.month] })],
);

export const models = sqliteTable("models", {
  /** Engine model name, e.g. `qwen3:1.7b`. */
  name: text("name").primaryKey(),
  /** From the latest inventory. */
  installed: integer("installed", { mode: "boolean" }).notNull(),
  /** Must be true for the model to be served. */
  exposed: integer("exposed", { mode: "boolean" }).notNull().default(false),
  displayName: text("display_name"),
  family: text("family"),
  parameterSize: text("parameter_size"),
  quantization: text("quantization"),
  sizeBytes: integer("size_bytes"),
  /** `num_ctx` sent to the engine; bigger uses more VRAM. */
  contextLength: integer("context_length").notNull().default(4096),
  /** Cap for `max_tokens`. */
  maxOutputTokens: integer("max_output_tokens").notNull().default(1024),
  defaultParams: text("default_params", { mode: "json" })
    .$type<ModelDefaultParams>()
    .notNull()
    .default({}),
  /** Default system prompt for chat. */
  systemPrompt: text("system_prompt"),
  /** From the engine, e.g. `["completion","thinking"]`. */
  capabilities: text("capabilities", { mode: "json" }).$type<readonly string[]>(),
  /** Last inventory that contained the model. */
  lastSeenAt: integer("last_seen_at"),
  updatedAt: integer("updated_at").notNull(),
});

/** Stable names for models. A model that still has an alias cannot be deleted. */
export const modelAliases = sqliteTable("model_aliases", {
  alias: text("alias").primaryKey(),
  modelName: text("model_name")
    .notNull()
    .references(() => models.name),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * One row per inference request with a valid body. Never holds prompt or response content.
 * `app_id` and `api_key_id` are plain references: a log write must not fail on another table.
 */
export const requestLogs = sqliteTable(
  "request_logs",
  {
    /** The requestId, also returned to clients as `id` / `x-request-id`. */
    id: text("id").primaryKey(),
    /** Request start. */
    at: integer("at").notNull(),
    source: text("source", { enum: ["api", "chat", "playground", "system"] }).notNull(),
    /** Null for non-API sources. */
    appId: text("app_id"),
    apiKeyId: text("api_key_id"),
    /** What the client asked for (alias or name). */
    requestedModel: text("requested_model").notNull(),
    /** The resolved model; null when the requested one was not found. */
    model: text("model"),
    stream: integer("stream", { mode: "boolean" }).notNull(),
    status: text("status", { enum: ["ok", "error", "cancelled"] }).notNull(),
    /** Public API error code. */
    errorCode: text("error_code"),
    /** 499 when the client cancelled. */
    httpStatus: integer("http_status").notNull(),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    queueMs: integer("queue_ms"),
    ttftMs: integer("ttft_ms"),
    totalMs: integer("total_ms"),
    loadMs: integer("load_ms"),
    evalMs: integer("eval_ms"),
    /** completion_tokens / eval seconds. */
    tokensPerSec: real("tokens_per_sec"),
  },
  (t) => [
    index("request_logs_at_idx").on(t.at),
    index("request_logs_app_id_at_idx").on(t.appId, t.at),
    index("request_logs_model_at_idx").on(t.model, t.at),
    index("request_logs_status_at_idx").on(t.status, t.at),
  ],
);

export const presets = sqliteTable("presets", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  /** Model name or alias. No foreign key, as in `conversations`. */
  model: text("model").notNull(),
  systemPrompt: text("system_prompt"),
  params: text("params", { mode: "json" }).$type<PresetParams>().notNull().default({}),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull().default("New chat"),
    /** Model name or alias for new turns. No foreign key: a chat outlives its model. */
    model: text("model").notNull(),
    /** A chat stays when its preset is deleted. */
    presetId: text("preset_id").references(() => presets.id, { onDelete: "set null" }),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("conversations_updated_at_idx").on(t.updatedAt)],
);

export const messages = sqliteTable(
  "messages",
  {
    /** UUIDv7, so ordering by id is the order of the chat. */
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["system", "user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    /** The "thinking" text, if the model produced it. */
    reasoning: text("reasoning"),
    /** For assistant messages. */
    model: text("model"),
    status: text("status", { enum: ["complete", "cancelled", "error"] }).notNull(),
    /** For assistant messages: the model did not get the whole chat, because it was too long. */
    truncated: integer("truncated", { mode: "boolean" }).notNull().default(false),
    /** `request_logs.id`. No foreign key: log rows are deleted after 90 days. */
    requestId: text("request_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("messages_conversation_id_id_idx").on(t.conversationId, t.id)],
);
