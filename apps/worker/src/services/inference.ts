import type { EnqueueBody } from "@llm-hub/protocol";
import { AppError, HubError, internalError, storageUnavailable } from "../errors.js";
import type { RateLimiter } from "../lib/rate-limiter.js";
import { errorText, log } from "../log.js";
import type { ChatRequest } from "../openai/schema.js";
import type {
  AuthenticatedKey,
  Clock,
  HubClient,
  HubStream,
  ModelRecord,
  ServingStore,
  UsageStore,
} from "./ports.js";
import { recordRefusal, usageMonth, type Refusal } from "./usage.js";

// What a `/v1` request may use, and the hub request made from it (ARCHITECTURE §2).

/** How long the engine keeps a model loaded after a request (docs/reference/configuration.md §4). */
export const KEEP_ALIVE = "5m";

export interface PublicModel {
  readonly id: string;
  readonly kind: "model" | "alias";
  readonly updatedAt: number;
}

/**
 * Refusals written to `request_logs`, per key (or for the dashboard's chat) and minute. A client that
 * retries in a loop would otherwise use up D1's daily writes, which stops every query, also the
 * owner's login. The rest are only in the access log. Each Worker isolate counts for itself, so this
 * is approximate.
 */
export const REFUSALS_LOGGED_PER_MINUTE = 10;

/** A key may use a model when its list has the model's name or the alias it was asked by. */
const allows = (key: AuthenticatedKey, requested: string, modelName: string): boolean =>
  key.allowedModels === null ||
  key.allowedModels.includes(requested) ||
  key.allowedModels.includes(modelName);

export const modelNotFound = (): AppError =>
  new AppError({
    code: "model_not_found",
    httpStatus: 404,
    message: "The model does not exist or is not available",
    param: "model",
  });

const modelNotAllowed = (): AppError =>
  new AppError({
    code: "model_not_allowed",
    httpStatus: 403,
    message: "This API key may not use this model",
    param: "model",
  });

const quotaExceeded = (): AppError =>
  new AppError({
    code: "quota_exceeded",
    httpStatus: 429,
    message: "This API key has used its monthly token quota",
  });

/** What a request may set; the rest comes from the model's settings. */
export type RequestedOptions = Pick<ChatRequest, "maxTokens" | "options"> & {
  readonly think?: boolean | undefined;
};

/** The model's defaults under the request's values. */
export function engineOptions(
  model: ModelRecord,
  request: RequestedOptions,
): EnqueueBody["options"] {
  const { temperature, top_p: topP, seed, think } = model.defaultParams;
  return {
    ...(temperature === undefined ? {} : { temperature }),
    ...(topP === undefined ? {} : { topP }),
    ...(seed === undefined ? {} : { seed }),
    ...request.options,
    maxTokens: Math.min(request.maxTokens ?? model.maxOutputTokens, model.maxOutputTokens),
    numCtx: model.contextLength,
    // Off unless somebody turned it on: /v1 drops the reasoning, which still uses up `maxTokens` (a
    // thinking model left alone can return an empty answer).
    think: request.think ?? think ?? false,
  };
}

export interface InferenceServiceDeps {
  readonly serving: ServingStore;
  readonly hub: HubClient;
  readonly clock: Clock;
  readonly usage: UsageStore;
  /** Shared by all requests of an isolate (`REFUSALS_LOGGED_PER_MINUTE`). */
  readonly refusals: RateLimiter;
}

/** The HTTP request around a chat call. */
export interface CallContext {
  readonly requestId: string;
  readonly signal?: AbortSignal;
  /** Lets work finish after the response was sent (`waitUntil`). */
  readonly defer: (work: Promise<void>) => void;
}

/**
 * Runs `work` and logs the request when the hub never accepted it (DATA_MODEL `request_logs`).
 * `work` puts the resolved model in `found`.
 */
export async function withRefusalLog(
  { usage, refusals, clock }: Pick<InferenceServiceDeps, "usage" | "refusals" | "clock">,
  request: Pick<Refusal, "at" | "source" | "key" | "requestedModel" | "stream">,
  call: CallContext,
  work: (found: { model?: string }) => Promise<HubStream>,
): Promise<HubStream> {
  const found: { model?: string } = {};
  try {
    return await work(found);
  } catch (error) {
    const now = clock.now();
    const logged = error instanceof HubError && error.logged;
    const caller = request.key?.apiKeyId ?? request.source;
    if (!logged && refusals.check(caller, REFUSALS_LOGGED_PER_MINUTE, now).ok) {
      refusals.record(caller, now);
      call.defer(
        recordRefusal(usage, {
          ...request,
          requestId: call.requestId,
          totalMs: now - request.at,
          model: found.model,
          error: error instanceof AppError ? error : internalError(),
        }),
      );
    }
    throw error;
  }
}

export class InferenceService {
  constructor(private readonly deps: InferenceServiceDeps) {}

  /** The models and aliases a key may use. */
  async listModels(key: AuthenticatedKey, requestId: string): Promise<PublicModel[]> {
    const { models, aliases } = await this.read(requestId, this.deps.serving.served());
    return [
      ...models
        .filter((m) => allows(key, m.name, m.name))
        .map((m) => ({ id: m.name, kind: "model" as const, updatedAt: m.updatedAt })),
      ...aliases
        .filter((a) => allows(key, a.alias, a.modelName))
        .map((a) => ({ id: a.alias, kind: "alias" as const, updatedAt: a.updatedAt })),
    ];
  }

  /** Checks the request, then hands it to the hub, which builds the whole response (ADR-015). */
  async chat(key: AuthenticatedKey, request: ChatRequest, call: CallContext): Promise<HubStream> {
    const at = this.deps.clock.now();
    const { model: requestedModel, stream } = request;
    return withRefusalLog(
      this.deps,
      { at, source: "api", key, requestedModel, stream },
      call,
      (found) => this.serve(key, request, call, at, found),
    );
  }

  private async serve(
    key: AuthenticatedKey,
    request: ChatRequest,
    { requestId, signal }: CallContext,
    at: number,
    found: { model?: string },
  ): Promise<HubStream> {
    const { apiKeyId, monthlyTokenQuota: quota } = key;
    const usage = quota === null ? undefined : { apiKeyId, month: usageMonth(at) };
    const { model, monthTokens } = await this.read(
      requestId,
      this.deps.serving.lookup(request.model, usage),
    );
    if (model === undefined || !model.installed || !model.exposed) throw modelNotFound();
    found.model = model.name;
    if (!allows(key, request.model, model.name)) throw modelNotAllowed();
    if (quota !== null && monthTokens >= quota) throw quotaExceeded();

    return this.deps.hub.enqueue(
      {
        requestId,
        priority: "api",
        apiKeyId,
        rpmLimit: key.rpmLimit,
        model: model.name,
        messages: request.messages,
        options: engineOptions(model, request),
        keepAlive: KEEP_ALIVE,
        output: request.stream
          ? {
              format: "openai-sse",
              publicModel: request.model,
              includeUsage: request.includeUsage,
            }
          : { format: "openai-json", publicModel: request.model },
        record: { at, source: "api", appId: key.appId, requestedModel: request.model },
      },
      signal,
    );
  }

  private async read<T>(requestId: string, query: Promise<T>): Promise<T> {
    try {
      return await query;
    } catch (error) {
      log("error", "serving.lookup_failed", { requestId, errorMessage: errorText(error) });
      throw storageUnavailable();
    }
  }
}
