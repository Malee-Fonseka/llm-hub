// Ports used by services (ARCHITECTURE §6, ADR-012). Services depend on these interfaces only;
// production implementations live in `adapters/`, tests pass fakes.

import type { EnqueueBody, HubState, OpRecord, OpsBody, RequestSource } from "@llm-hub/protocol";
import type { AuditAction, AuditCategory } from "./audit-actions.js";

/** Creates identifiers. Production: UUIDv7 (time-sortable, ADR-007). */
export interface IdGen {
  newId(): string;
}

/** Current time as UTC epoch milliseconds. */
export interface Clock {
  now(): number;
}

/** NodeHub's answer to an accepted request: the client response, built by the hub (ADR-015). */
export interface HubStream {
  readonly contentType: string;
  /** Pass through unchanged: the Worker never reads model output in JS. */
  readonly body: ReadableStream<Uint8Array>;
}

/**
 * The hub (ARCHITECTURE §6, ADR-012). `enqueue` throws an `AppError` when the request fails before
 * the response starts: a `HubError` that says whether the hub has logged it.
 */
export interface HubClient {
  enqueue(body: EnqueueBody, signal?: AbortSignal): Promise<HubStream>;
  /** The client went away before the response started. Never throws. */
  cancel(requestId: string): Promise<void>;
  /** Presence, pause, and the connector's last inventory and metrics (`GET /state`). */
  state(): Promise<HubState>;
  /** Pauses or resumes the node; false when it was already so. */
  setPaused(paused: boolean): Promise<boolean>;
  /** Sends a model operation to the PC and returns its id. Throws when the hub refuses it. */
  startOp(body: OpsBody): Promise<string>;
  /** The model operations of the last 24 hours, the newest first. */
  ops(): Promise<OpRecord[]>;
  op(opId: string): Promise<OpRecord | undefined>;
  /** False for an unknown operation. One that has ended stays as it is. */
  cancelOp(opId: string): Promise<boolean>;
}

/** What `/v1` may serve: installed and exposed models, with the aliases that point to them. */
export interface ServedModels {
  readonly models: readonly ModelRecord[];
  readonly aliases: readonly AliasRecord[];
}

export interface ServingLookup {
  /** The model or the alias's target, also when hidden or removed from the PC. */
  readonly model: ModelRecord | undefined;
  /** Tokens the key has used in the month; 0 when `usage` was not asked for. */
  readonly monthTokens: number;
}

/** What serving `/v1` reads from storage, each in one round trip. */
export interface ServingStore {
  served(): Promise<ServedModels>;
  /** Resolves an alias or model name (an alias wins) and reads the key's usage if given. */
  lookup(
    requested: string,
    usage?: { readonly apiKeyId: string; readonly month: string },
  ): Promise<ServingLookup>;
}

/** `playground` is only in rows from before version 2, which removed it. */
export type LoggedSource = RequestSource | "playground";

/** A `request_logs` row. */
export interface RequestLogEntry {
  readonly id: string;
  readonly at: number;
  readonly source: LoggedSource;
  readonly appId: string | null;
  readonly apiKeyId: string | null;
  readonly requestedModel: string;
  readonly model: string | null;
  readonly stream: boolean;
  readonly status: "ok" | "error" | "cancelled";
  readonly errorCode: string | null;
  readonly httpStatus: number;
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly queueMs: number | null;
  readonly ttftMs: number | null;
  readonly totalMs: number | null;
  readonly loadMs: number | null;
  readonly evalMs: number | null;
  readonly tokensPerSec: number | null;
}

/** One request and its tokens, added to a key's month. */
export interface UsageCharge {
  readonly apiKeyId: string;
  /** `YYYY-MM`, UTC. */
  readonly month: string;
  readonly tokens: number;
}

/** What the model wrote in a chat (a `messages` row). */
export interface ChatAnswer {
  readonly id: string;
  readonly conversationId: string;
  /** The message it answers. */
  readonly replyTo: string;
  /** The answer it takes the place of. */
  readonly replaces?: string | undefined;
  readonly content: string;
  readonly reasoning: string | null;
  /** The resolved model, not the alias. */
  readonly model: string;
  readonly status: "complete" | "cancelled" | "error";
  readonly truncated: boolean;
  readonly requestId: string;
  readonly createdAt: number;
}

export interface UsageStore {
  /**
   * A request the hub accepted: the row, the charge and the answer in one batch. The charge is
   * dropped when the key is gone. An answer is
   * dropped when the message it answers, or the answer it replaces, is gone.
   */
  ended(entry: RequestLogEntry, charge?: UsageCharge, answer?: ChatAnswer): Promise<void>;
  /** A request the hub never accepted. Keeps an existing row with the same id. */
  refused(entry: RequestLogEntry): Promise<void>;
}

/** Tables whose rows are deleted by age (`at`). */
export type AgedTable = "login_attempts" | "audit_log" | "request_logs";

export interface RetentionStore {
  /** Deletes at most `limit` rows older than `before`, oldest first; returns how many. */
  deleteOldest(table: AgedTable, before: number, limit: number): Promise<number>;
  /** Past their expiry, or not used since `idleBefore`; returns how many. */
  deleteExpiredSessions(now: number, idleBefore: number): Promise<number>;
}

/** A period (`to` is not included) and an optional source, of at most 90 days. */
interface UsageRange {
  readonly from: number;
  readonly to: number;
  readonly source?: LoggedSource | undefined;
}

export interface UsageSummaryQuery extends UsageRange {
  readonly groupBy: "day" | "model" | "app";
  /** Minutes east of UTC: where a day starts. */
  readonly utcOffsetMinutes: number;
}

/** Sums over the `request_logs` rows with the same key. */
export interface UsageGroup {
  /** Days since 1970 at that offset, a model name or an app id. */
  readonly key: string | number | null;
  readonly requests: number;
  readonly errors: number;
  readonly cancelled: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Successful, but the model had to be loaded first. */
  readonly coldStarts: number;
  /** The sum and count below are over successful requests that were not cold starts. */
  readonly tokensPerSecSum: number;
  readonly tokensPerSecCount: number;
}

export interface RequestLogQuery extends UsageRange {
  readonly appId?: string | undefined;
  /** The resolved model, not the alias. */
  readonly model?: string | undefined;
  readonly status?: RequestLogEntry["status"] | undefined;
  readonly after?: PageCursor | undefined;
}

export interface UsageReportStore {
  /** One query; groups come in no particular order. */
  summary(query: UsageSummaryQuery): Promise<UsageGroup[]>;
  /** Newest first. */
  requests(query: RequestLogQuery, limit: number): Promise<RequestLogEntry[]>;
}

/** Result of a password check (SECURITY §2). */
export interface PasswordCheck {
  readonly ok: boolean;
  /** Stored with fewer iterations than configured: store a fresh hash after a successful login. */
  readonly needsRehash: boolean;
}

/**
 * Cryptography (ARCHITECTURE §6, SECURITY §2/§6). Byte results that leave the process are
 * base64url strings. Keys are passed in (from env secrets), never read here.
 */
export interface Crypto {
  randomBytes(n: number): Uint8Array<ArrayBuffer>;
  /** Random token as base64url; default 32 bytes (256 bits). */
  randomToken(bytes?: number): string;
  /** SHA-256 as base64url. */
  sha256(data: string | Uint8Array<ArrayBuffer>): Promise<string>;
  /** HMAC-SHA256(key, data) as base64url (e.g. API keys with the pepper). */
  hmacSha256(key: string, data: string): Promise<string>;
  /** AES-256-GCM with a random 96-bit IV; `keyB64` is standard base64 of 32 bytes. → `iv.ciphertext` */
  aesGcmEncrypt(keyB64: string, plaintext: Uint8Array<ArrayBuffer>): Promise<string>;
  /** Throws if the key is wrong or the data was changed. */
  aesGcmDecrypt(keyB64: string, sealed: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Constant-time string comparison (UTF-8 bytes). */
  timingSafeEqual(a: string, b: string): boolean;
  hashPassword(password: string): Promise<string>;
  /** Throws if `stored` is malformed (a bug or a bad manual edit, never caller input). */
  verifyPassword(password: string, stored: string): Promise<PasswordCheck>;
  /** 20 random bytes. */
  newTotpSecret(): Uint8Array<ArrayBuffer>;
  /** The matched counter, or undefined; skips counters ≤ `lastCounter` (replay). */
  verifyTotp(
    secret: Uint8Array<ArrayBuffer>,
    code: string,
    nowMs: number,
    lastCounter?: number | null,
  ): Promise<number | undefined>;
  otpauthUrl(account: string, secret: Uint8Array<ArrayBuffer>): string;
}

// ── Stores (implemented by repositories/; services see only these) ──────────────────────────────

export interface AdminRecord {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly totpSecretEnc: string | null;
  readonly totpEnabled: boolean;
  readonly totpLastCounter: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AdminStore {
  findById(id: string): Promise<AdminRecord | undefined>;
  findByUsername(username: string): Promise<AdminRecord | undefined>;
  /** False, and nothing changes, when `from` is not the stored hash any more. */
  replacePasswordHash(id: string, from: string, to: string, now: number): Promise<boolean>;
  /** Stores a pending secret. False when TOTP is on: then nothing changes. */
  setTotpSecret(id: string, totpSecretEnc: string, now: number): Promise<boolean>;
  /** False when TOTP is on, or when `totpSecretEnc` is not the pending secret any more. */
  enableTotp(id: string, totpSecretEnc: string, counter: number, now: number): Promise<boolean>;
  /** False when `counter` is not newer than the stored one (replay). */
  advanceTotpCounter(id: string, counter: number, now: number): Promise<boolean>;
}

export interface SessionRecord {
  readonly idHash: string;
  readonly userId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly lastSeenAt: number;
  readonly mfaPassed: boolean;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface SessionStore {
  create(session: SessionRecord): Promise<void>;
  findByIdHash(idHash: string): Promise<SessionRecord | undefined>;
  touch(idHash: string, now: number): Promise<void>;
  delete(idHash: string): Promise<void>;
  /** Returns how many were deleted. */
  deleteOthers(userId: string, keepIdHash: string): Promise<number>;
  /** Puts `session` in the place of another one, in one step. False when that one is gone. */
  replace(idHash: string, session: SessionRecord): Promise<boolean>;
  /** Deletes every session of the user and adds this one, in one step. Returns how many were deleted. */
  replaceAll(session: SessionRecord): Promise<number>;
}

export type LoginStage = "password" | "totp";

/** Starts the source of a known browser's attempts. No address starts like this. */
export const KNOWN_BROWSER_SOURCE = "browser:";

/** Reached with `max` failures within `windowMs`: from one source, or in one stage by all strangers. */
export type AttemptLimit = { readonly max: number; readonly windowMs: number } & (
  { readonly source: string } | { readonly strangersAt: LoginStage }
);

export interface LoginAttempt {
  readonly id: string;
  /** Who is counted: an address, an IPv6 network, or a known browser. */
  readonly source: string;
  readonly at: number;
  readonly stage: LoginStage;
}

export interface LoginAttemptStore {
  /**
   * Writes the attempt as failed, before it is checked. False, and nothing written, when a limit is
   * reached. One statement, so attempts at the same moment cannot pass a limit together.
   */
  begin(attempt: LoginAttempt, limits: readonly AttemptLimit[]): Promise<boolean>;
  /** The attempt was right after all. */
  succeeded(id: string): Promise<void>;
  /** When the limit lets the next attempt in; undefined when it is not reached. */
  reachedUntil(limit: AttemptLimit, now: number): Promise<number | undefined>;
}

export interface RecoveryCodeStore {
  /** Replaces all of the user's codes (one batch). */
  replaceAll(userId: string, codes: readonly { id: string; codeHash: string }[]): Promise<void>;
  /** Marks an unused code used; false if there is no such unused code. */
  use(userId: string, codeHash: string, now: number): Promise<boolean>;
}

export interface AuditEvent {
  readonly action: AuditAction;
  readonly targetType?: string | undefined;
  readonly targetId?: string | undefined;
  /** Flat object of ids, names, codes and counts; never secrets, prompts or answers. */
  readonly details?: Readonly<Record<string, string | number | boolean | null>> | undefined;
  readonly ip?: string | undefined;
}

export interface AuditLog {
  write(event: AuditEvent & { id: string; at: number }): Promise<void>;
}

/** The last row of a page, in a list ordered newest first by (at, id). */
export interface PageCursor {
  readonly at: number;
  readonly id: string;
}

export interface AuditRow {
  readonly id: string;
  readonly at: number;
  readonly action: string;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly details: NonNullable<AuditEvent["details"]> | null;
  readonly ip: string | null;
}

export interface AuditReader {
  /** Newest first, from the row after `after`. Without a category: also actions no category has. */
  list(limit: number, after?: PageCursor, category?: AuditCategory): Promise<AuditRow[]>;
}

/** Owner-set request defaults of a model (DATA_MODEL `models.default_params`). */
export interface ModelDefaultParams {
  readonly temperature?: number | undefined;
  readonly top_p?: number | undefined;
  readonly seed?: number | undefined;
  readonly think?: boolean | undefined;
}

/** A `conversations` row. */
export interface ConversationRecord {
  readonly id: string;
  readonly title: string;
  /** Model name or alias for new turns. */
  readonly model: string;
  readonly presetId: string | null;
  readonly pinned: boolean;
  readonly createdAt: number;
  /** When the last message was sent. Renaming or pinning does not change it. */
  readonly updatedAt: number;
}

export interface ConversationChanges {
  readonly title?: string | undefined;
  readonly model?: string | undefined;
  readonly presetId?: string | null | undefined;
  readonly pinned?: boolean | undefined;
}

/** A `messages` row, with what the request log knows about it (for 90 days). */
export interface ChatMessageRecord {
  readonly id: string;
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
  readonly reasoning: string | null;
  readonly model: string | null;
  readonly status: ChatAnswer["status"];
  readonly truncated: boolean;
  readonly requestId: string | null;
  readonly createdAt: number;
  readonly stats: Pick<
    RequestLogEntry,
    | "httpStatus"
    | "errorCode"
    | "promptTokens"
    | "completionTokens"
    | "ttftMs"
    | "totalMs"
    | "tokensPerSec"
  > | null;
}

/** What is needed to answer in a chat. */
export interface ChatTurn {
  readonly conversation: ConversationRecord;
  readonly preset: { readonly systemPrompt: string | null; readonly params: PresetParams } | null;
  /** The newest messages, oldest first. */
  readonly history: readonly Pick<ChatMessageRecord, "id" | "role" | "content" | "status">[];
}

export interface NewUserMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly content: string;
  readonly createdAt: number;
}

/** Changes a title only while it is still `from`, so one the owner typed meanwhile stays. */
export interface TitleChange {
  readonly from: string;
  readonly to: string;
}

export interface ChatStore {
  /** Chats that are not pinned, newest first. */
  list(limit: number, after?: PageCursor): Promise<ConversationRecord[]>;
  pinned(limit: number): Promise<ConversationRecord[]>;
  /** Chats with `text` in their title, newest first. */
  search(text: string, limit: number): Promise<ConversationRecord[]>;
  find(id: string): Promise<ConversationRecord | undefined>;
  create(conversation: ConversationRecord): Promise<void>;
  update(id: string, changes: ConversationChanges): Promise<ConversationRecord | undefined>;
  /** Its messages go with it. False when there was no such chat. */
  delete(id: string): Promise<boolean>;
  presetExists(id: string): Promise<boolean>;
  /** The newest messages before `before` (a message id), newest first. */
  messages(id: string, limit: number, before?: string): Promise<ChatMessageRecord[]>;
  /** One round trip. `limit` is for the history. */
  turn(id: string, limit: number): Promise<ChatTurn | undefined>;
  /** Adds the owner's message and moves the chat to the top. */
  addUserMessage(message: NewUserMessage, title?: TitleChange): Promise<void>;
  /**
   * The same, in the place of the owner's last message `last` and its answers. False, and nothing
   * changes, when it is not the last one any more.
   */
  replaceLast(last: string, message: NewUserMessage, title?: TitleChange): Promise<boolean>;
  retitle(id: string, title: TitleChange): Promise<void>;
}

/** Request parameters saved in a preset (DATA_MODEL `presets.params`). */
export interface PresetParams {
  readonly temperature?: number | undefined;
  readonly top_p?: number | undefined;
  readonly max_tokens?: number | undefined;
  readonly think?: boolean | undefined;
}

export interface PresetRecord {
  readonly id: string;
  readonly name: string;
  /** Model name or alias; may be one that is not available. */
  readonly model: string;
  readonly systemPrompt: string | null;
  readonly params: PresetParams;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Absent or undefined: stays as it is. `params` is replaced as a whole. */
export type PresetChanges = {
  readonly [K in "name" | "model" | "systemPrompt" | "params"]?: PresetRecord[K] | undefined;
};

export interface PresetStore {
  /** By name. */
  list(): Promise<PresetRecord[]>;
  count(): Promise<number>;
  /** False when the name is taken. */
  create(preset: PresetRecord): Promise<boolean>;
  nameTaken(name: string, exceptId: string): Promise<boolean>;
  /** Undefined when there is no such preset. */
  update(id: string, changes: PresetChanges, now: number): Promise<PresetRecord | undefined>;
  /** Chats that use it stay, without a preset. False when there was none. */
  delete(id: string): Promise<boolean>;
}

/** What the engine reports about a model; the rest of a `ModelRecord` is the owner's. */
export interface ModelMetadata {
  readonly name: string;
  readonly family: string | null;
  readonly parameterSize: string | null;
  readonly quantization: string | null;
  readonly sizeBytes: number | null;
  readonly capabilities: readonly string[] | null;
}

/** What the owner can change about a model. Absent or undefined: stays as it is. */
export interface ModelSettings {
  readonly exposed?: boolean | undefined;
  readonly displayName?: string | null | undefined;
  readonly contextLength?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  /** Replaced as a whole. */
  readonly defaultParams?: ModelDefaultParams | undefined;
  readonly systemPrompt?: string | null | undefined;
}

export interface ModelRecord extends ModelMetadata {
  readonly installed: boolean;
  readonly exposed: boolean;
  readonly displayName: string | null;
  readonly contextLength: number;
  readonly maxOutputTokens: number;
  readonly defaultParams: ModelDefaultParams;
  readonly systemPrompt: string | null;
  readonly lastSeenAt: number | null;
  readonly updatedAt: number;
}

/** What a sync has to write. Empty lists: nothing changed. */
export interface SyncPlan {
  /** New, returning or changed models, with the engine's metadata. */
  readonly upsert: readonly ModelMetadata[];
  /** Installed in the table, but no longer on the PC. */
  readonly missing: readonly string[];
  /** Unchanged models whose `last_seen_at` is due. */
  readonly seen: readonly string[];
}

export interface ModelStore {
  /** Ordered by name, including models no longer installed. */
  list(): Promise<ModelRecord[]>;
  find(name: string): Promise<ModelRecord | undefined>;
  /** One batch. Leaves the owner's settings alone; `seenAt` null leaves `last_seen_at` too. */
  applySync(plan: SyncPlan, now: number, seenAt: number | null): Promise<void>;
  /** Undefined when there is no such model. */
  update(name: string, settings: ModelSettings, now: number): Promise<ModelRecord | undefined>;
}

export interface AliasRecord {
  readonly alias: string;
  readonly modelName: string;
  readonly updatedAt: number;
}

export interface AliasStore {
  list(): Promise<AliasRecord[]>;
  /** Creates or retargets. */
  set(record: AliasRecord): Promise<void>;
  /** False when there was no such alias. */
  delete(alias: string): Promise<boolean>;
}

export interface AppRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AppSummary extends AppRecord {
  readonly keyCount: number;
  /** Not revoked and not expired. */
  readonly activeKeyCount: number;
  /** The newest use of any of its keys. */
  readonly lastUsedAt: number | null;
}

export interface AppStore {
  /** Ordered by name. One query for all counts. */
  list(now: number): Promise<AppSummary[]>;
  find(id: string, now: number): Promise<AppSummary | undefined>;
  /** False when the name is taken. */
  create(app: AppRecord): Promise<boolean>;
  /** Whether an application other than `exceptId` has this name. */
  nameTaken(name: string, exceptId: string): Promise<boolean>;
  update(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
    now: number,
  ): Promise<void>;
  /**
   * Deletes it with its keys and their monthly totals, all or nothing. False when it has an active
   * key, or is already gone. Its request logs stay.
   */
  delete(id: string, now: number): Promise<boolean>;
}

/** The limits the owner sets on a key. */
export interface ApiKeySettings {
  readonly name: string;
  /** Model names or aliases; null = all exposed models. */
  readonly allowedModels: readonly string[] | null;
  /** Requests per minute. */
  readonly rpmLimit: number;
  /** Prompt + completion tokens per month; null = unlimited. */
  readonly monthlyTokenQuota: number | null;
  readonly expiresAt: number | null;
}

/** A key without its HMAC, which stays inside the repository. */
export interface ApiKeyRecord extends ApiKeySettings {
  readonly id: string;
  readonly appId: string;
  /** Public lookup id, part of the key. */
  readonly keyId: string;
  readonly last4: string;
  readonly revokedAt: number | null;
  readonly lastUsedAt: number | null;
  readonly createdAt: number;
}

export type ApiKeyPatch = {
  readonly [K in keyof ApiKeySettings]?: ApiKeySettings[K] | undefined;
};

/** What a key has used in one month (UTC), as the quota check counts it. */
export interface KeyMonthUsage {
  readonly monthRequests: number;
  readonly monthTokens: number;
}

export interface ApiKeyStore {
  /** Newest first, with the usage in `month` (`YYYY-MM`). */
  listByApp(appId: string, month: string): Promise<(ApiKeyRecord & KeyMonthUsage)[]>;
  find(id: string): Promise<ApiKeyRecord | undefined>;
  create(key: ApiKeyRecord, secretHmac: string): Promise<void>;
  /** Undefined when there is no such key or it is revoked. */
  update(id: string, patch: ApiKeyPatch): Promise<ApiKeyRecord | undefined>;
  /** False when there was nothing to revoke. */
  revoke(id: string, now: number): Promise<boolean>;
}

/** What the key check needs, the HMAC included. Only `ApiKeyAuthStore` returns it. */
export interface ApiKeyAuthRecord {
  readonly key: ApiKeyRecord;
  readonly secretHmac: string;
}

/** A verified key, as `/v1` routes see it. */
export interface AuthenticatedKey {
  readonly apiKeyId: string;
  readonly appId: string;
  /** Public id, safe to log. */
  readonly keyId: string;
  /** Model names or aliases; null = all exposed models. */
  readonly allowedModels: readonly string[] | null;
  readonly rpmLimit: number;
  readonly monthlyTokenQuota: number | null;
  readonly lastUsedAt: number | null;
}

export interface ApiKeyAuthStore {
  findForAuth(keyId: string): Promise<ApiKeyAuthRecord | undefined>;
  /** Sets `last_used_at`, unless a concurrent request set it after `before`. */
  touchLastUsed(id: string, now: number, before: number): Promise<void>;
}
