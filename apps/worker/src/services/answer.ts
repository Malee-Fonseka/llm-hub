import type { EnqueueBody, EnqueueRecord } from "@llm-hub/protocol";
import type { RateLimiter } from "../lib/rate-limiter.js";
import { buildContext, type HistoryMessage } from "./context.js";
import {
  engineOptions,
  KEEP_ALIVE,
  modelNotFound,
  withRefusalLog,
  type CallContext,
  type RequestedOptions,
} from "./inference.js";
import type {
  Clock,
  HubClient,
  HubStream,
  IdGen,
  ModelRecord,
  PresetParams,
  ServingStore,
  UsageStore,
} from "./ports.js";

// An answer for the owner in one of their chats (ARCHITECTURE §5).

/** `buildContext` sends at most this many messages, with the one to answer. */
export const HISTORY_MAX = 200;

export interface AnswerDeps {
  readonly serving: ServingStore;
  readonly hub: HubClient;
  readonly usage: UsageStore;
  readonly refusals: RateLimiter;
  readonly clock: Clock;
  readonly ids: IdGen;
}

export interface Question {
  readonly at: number;
  /** Model name or alias. */
  readonly model: string;
  /** Goes before the model's own system prompt. */
  readonly systemPrompt: string | null | undefined;
  /** What to use for each setting, first the request's. The model's own settings come last. */
  readonly params: PresetParams;
  readonly presetParams?: PresetParams | undefined;
  /** Oldest first; the last one is answered. */
  readonly history: readonly HistoryMessage[];
  /** Where to store the answer. */
  readonly chat: Omit<NonNullable<EnqueueRecord["chat"]>, "messageId">;
}

/** The request's parameters over the preset's. The model's own settings come last. */
export function requestedOptions(
  model: ModelRecord,
  preset: PresetParams,
  request: PresetParams,
): RequestedOptions {
  const temperature = request.temperature ?? preset.temperature;
  const topP = request.top_p ?? preset.top_p;
  const think = request.think ?? preset.think;
  // A preset can be used with any model; the engine refuses thinking for one that cannot.
  const cannot = model.capabilities?.includes("thinking") === false;
  return {
    maxTokens: request.max_tokens ?? preset.max_tokens,
    options: {
      ...(temperature === undefined ? {} : { temperature }),
      ...(topP === undefined ? {} : { topP }),
    },
    think: cannot ? false : think,
  };
}

/** Asks the hub for an answer in the `chat` format. `store` runs once the model is known. */
export function streamAnswer(
  deps: AnswerDeps,
  question: Question,
  call: CallContext,
  store?: () => Promise<void>,
): Promise<HubStream> {
  const { at, model: requestedModel, history, chat } = question;
  const source = "chat" as const;
  const refusal = { at, source, key: undefined, requestedModel, stream: true };
  return withRefusalLog(deps, refusal, call, async (found) => {
    const { model } = await deps.serving.lookup(requestedModel);
    if (model === undefined || !model.installed || !model.exposed) throw modelNotFound();
    found.model = model.name;
    await store?.();
    const options = engineOptions(
      model,
      requestedOptions(model, question.presetParams ?? {}, question.params),
    );
    const context = buildContext({
      systemPrompts: [question.systemPrompt, model.systemPrompt],
      history: history.slice(-HISTORY_MAX),
      contextLength: options.numCtx,
      maxTokens: options.maxTokens,
    });
    const messageId = deps.ids.newId();
    const body: EnqueueBody = {
      requestId: call.requestId,
      priority: "interactive",
      model: model.name,
      messages: context.messages,
      options,
      keepAlive: KEEP_ALIVE,
      output: {
        format: "chat",
        messageId,
        truncated: context.truncated || history.length > HISTORY_MAX,
      },
      record: { at, source, requestedModel, chat: { ...chat, messageId } },
    };
    return deps.hub.enqueue(body, call.signal);
  });
}
