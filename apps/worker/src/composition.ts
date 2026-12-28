import { dbFor } from "./db/client.js";
import { AdminRepository } from "./repositories/admin.js";
import { AliasRepository } from "./repositories/aliases.js";
import { ApiKeyRepository } from "./repositories/api-keys.js";
import { ApplicationRepository } from "./repositories/apps.js";
import { AuditRepository } from "./repositories/audit.js";
import { ChatRepository } from "./repositories/chat.js";
import { LoginAttemptRepository } from "./repositories/login-attempts.js";
import { ModelRepository } from "./repositories/models.js";
import { RecoveryCodeRepository } from "./repositories/recovery-codes.js";
import { RetentionRepository } from "./repositories/retention.js";
import { PresetRepository } from "./repositories/presets.js";
import { ServingRepository } from "./repositories/serving.js";
import { SessionRepository } from "./repositories/sessions.js";
import { UsageReportRepository } from "./repositories/usage-report.js";
import { UsageRepository } from "./repositories/usage.js";
import type { RateLimiter } from "./lib/rate-limiter.js";
import { ApiKeyAuthenticator } from "./services/api-key-auth.js";
import { AppService } from "./services/apps.js";
import { AuditService } from "./services/audit.js";
import { AuthService } from "./services/auth.js";
import { ChatService } from "./services/chat.js";
import { PresetService } from "./services/presets.js";
import { InferenceService } from "./services/inference.js";
import { KeyService } from "./services/keys.js";
import { ModelOpsService } from "./services/model-ops.js";
import { ModelService } from "./services/models.js";
import { NodeService } from "./services/node.js";
import type { Clock, Crypto, HubClient, IdGen } from "./services/ports.js";
import { RetentionService } from "./services/retention.js";
import { SessionService } from "./services/sessions.js";
import { UsageReportService } from "./services/usage-report.js";
import type { Settings } from "./settings.js";

// Wiring: builds services from a request's env and the app's adapters (ARCHITECTURE §6).
// Construction is cheap (no I/O), so it happens per request.

export interface CoreDeps {
  readonly ids: IdGen;
  readonly clock: Clock;
  readonly crypto: Crypto;
}

export function sessionService(env: Settings, deps: CoreDeps): SessionService {
  return new SessionService({
    sessions: new SessionRepository(dbFor(env.DB)),
    crypto: deps.crypto,
    clock: deps.clock,
  });
}

export function authService(env: Settings, deps: CoreDeps): AuthService {
  const db = dbFor(env.DB);
  return new AuthService({
    admins: new AdminRepository(db),
    sessions: sessionService(env, deps),
    attempts: new LoginAttemptRepository(db),
    recovery: new RecoveryCodeRepository(db),
    audit: new AuditRepository(db),
    crypto: deps.crypto,
    clock: deps.clock,
    ids: deps.ids,
    totpKey: env.TOTP_ENC_KEY,
  });
}

export function modelService(env: Settings, deps: CoreDeps, hub: HubClient): ModelService {
  const db = dbFor(env.DB);
  return new ModelService({
    models: new ModelRepository(db),
    aliases: new AliasRepository(db),
    hub,
    audit: new AuditRepository(db),
    clock: deps.clock,
    ids: deps.ids,
  });
}

export function modelOpsService(env: Settings, deps: CoreDeps, hub: HubClient): ModelOpsService {
  const db = dbFor(env.DB);
  return new ModelOpsService({
    models: modelService(env, deps, hub),
    aliases: new AliasRepository(db),
    hub,
    audit: new AuditRepository(db),
    clock: deps.clock,
    ids: deps.ids,
  });
}

export function nodeService(env: Settings, deps: CoreDeps, hub: HubClient): NodeService {
  return new NodeService({
    hub,
    audit: new AuditRepository(dbFor(env.DB)),
    clock: deps.clock,
    ids: deps.ids,
  });
}

export function appService(env: Settings, deps: CoreDeps): AppService {
  const db = dbFor(env.DB);
  return new AppService({
    apps: new ApplicationRepository(db),
    audit: new AuditRepository(db),
    clock: deps.clock,
    ids: deps.ids,
  });
}

export function keyService(env: Settings, deps: CoreDeps): KeyService {
  const db = dbFor(env.DB);
  return new KeyService({
    apps: new ApplicationRepository(db),
    keys: new ApiKeyRepository(db),
    models: new ModelRepository(db),
    aliases: new AliasRepository(db),
    audit: new AuditRepository(db),
    crypto: deps.crypto,
    clock: deps.clock,
    ids: deps.ids,
    pepper: env.API_KEY_PEPPER,
  });
}

export const usageReportService = (env: Settings): UsageReportService =>
  new UsageReportService(new UsageReportRepository(dbFor(env.DB)));

export const auditService = (env: Settings): AuditService =>
  new AuditService(new AuditRepository(dbFor(env.DB)));

export function apiKeyAuthenticator(env: Settings, deps: CoreDeps): ApiKeyAuthenticator {
  return new ApiKeyAuthenticator({
    keys: new ApiKeyRepository(dbFor(env.DB)),
    crypto: deps.crypto,
    clock: deps.clock,
    pepper: env.API_KEY_PEPPER,
  });
}

export const retentionService = (env: Settings, deps: Pick<CoreDeps, "clock">): RetentionService =>
  new RetentionService({ store: new RetentionRepository(dbFor(env.DB)), clock: deps.clock });

export function chatService(
  env: Settings,
  deps: CoreDeps,
  hub: HubClient,
  refusals: RateLimiter,
): ChatService {
  const db = dbFor(env.DB);
  return new ChatService({
    chats: new ChatRepository(db),
    serving: new ServingRepository(db),
    usage: new UsageRepository(db),
    refusals,
    hub,
    clock: deps.clock,
    ids: deps.ids,
  });
}

export const presetService = (env: Settings, deps: CoreDeps): PresetService =>
  new PresetService({
    presets: new PresetRepository(dbFor(env.DB)),
    clock: deps.clock,
    ids: deps.ids,
  });

export function inferenceService(
  env: Settings,
  deps: CoreDeps,
  hub: HubClient,
  refusals: RateLimiter,
): InferenceService {
  const db = dbFor(env.DB);
  return new InferenceService({
    serving: new ServingRepository(db),
    usage: new UsageRepository(db),
    refusals,
    hub,
    clock: deps.clock,
  });
}
