import { z } from "zod";
import { internalCode } from "./codes.js";
import {
  gpuInfo,
  inventoryPayload,
  metricsPayload,
  opProgressPayload,
} from "./frames.connector.js";
import { chatMessages, inferenceOptions } from "./frames.hub.js";
import { count, epochMs, keepAlive, modelName, tokenLimit, uuid } from "./limits.js";

// Worker ⇄ NodeHub internal API over the DO stub's `fetch` (CONNECTOR_PROTOCOL.md §9).

/** What the client asked for: an alias or a model name. */
const requestedModel = z.string().min(1).max(128);

/** The response the hub builds for the client (ADR-015). The Worker passes it through unchanged. */
export const enqueueOutput = z.discriminatedUnion("format", [
  /** SSE of raw `HubEvent`s (the hub's tests; no route asks for it). Starts at once. */
  z.object({ format: z.literal("events") }),
  /** OpenAI `chat.completion.chunk` SSE. Starts at the first token. */
  z.object({
    format: z.literal("openai-sse"),
    publicModel: requestedModel,
    includeUsage: z.boolean(),
  }),
  /** One OpenAI `chat.completion` JSON. Starts at the end. */
  z.object({ format: z.literal("openai-json"), publicModel: requestedModel }),
  /** SPA chat SSE (API.md §2). Starts at once. */
  z.object({ format: z.literal("chat"), messageId: uuid, truncated: z.boolean() }),
]);
export type EnqueueOutput = z.infer<typeof enqueueOutput>;

export const requestSource = z.enum(["api", "chat", "system"]);
export type RequestSource = z.infer<typeof requestSource>;

/**
 * What the hub writes to D1 when the request ends, in one batch: the `request_logs` row, the
 * `key_usage_monthly` upsert when `apiKeyId` is set, and the assistant message when `chat` is set.
 */
export const enqueueRecord = z.object({
  /** Request start, epoch ms. */
  at: epochMs,
  source: requestSource,
  appId: uuid.optional(),
  requestedModel,
  chat: z
    .object({
      conversationId: uuid,
      /** The id of the answer. */
      messageId: uuid,
      /** The owner's message. The answer is dropped when it is gone: the chat was edited meanwhile. */
      replyTo: uuid,
      /** The answer that this one takes the place of, once it has some text. */
      replaces: uuid.optional(),
      /** The chat's automatic title: the hub asks the model for a better one after the answer. */
      title: z.string().optional(),
    })
    .optional(),
});
export type EnqueueRecord = z.infer<typeof enqueueRecord>;

const timeoutMs = z.number().int().positive();

/**
 * Shorter limits for this request (tests). The hub uses the smaller of each value and its default,
 * so this can only shorten a limit, never lengthen it.
 */
export const enqueueTimeouts = z.object({
  queueMs: timeoutMs.optional(),
  firstTokenMs: timeoutMs.optional(),
  idleMs: timeoutMs.optional(),
  maxMs: timeoutMs.optional(),
});
export type EnqueueTimeouts = z.infer<typeof enqueueTimeouts>;

export const enqueueBody = z.object({
  requestId: uuid,
  priority: z.enum(["interactive", "api"]),
  apiKeyId: uuid.optional(),
  rpmLimit: z.number().int().positive().optional(),
  model: modelName,
  messages: chatMessages,
  options: inferenceOptions,
  keepAlive,
  output: enqueueOutput,
  /** Without it nothing is written. */
  record: enqueueRecord.optional(),
  timeouts: enqueueTimeouts.optional(),
});
export type EnqueueBody = z.infer<typeof enqueueBody>;

/** `POST /cancel`: the client went away. Answered with 204, also for an unknown request. */
export const cancelBody = z.object({ requestId: uuid });
export type CancelBody = z.infer<typeof cancelBody>;

/** JSON error body of `/enqueue` when it fails before the client response starts. */
export const hubRejection = z.object({
  code: internalCode,
  message: z.string().max(1000),
  retryAfterSec: z.number().int().positive().optional(),
  /** True when the hub had accepted the request and already wrote its `record`. */
  logged: z.boolean(),
});
export type HubRejection = z.infer<typeof hubRejection>;

export const nodeInfo = z.object({
  nodeId: z.string().min(1).max(128),
  connectorVersion: z.string().min(1).max(64),
  protocolVersion: z.number().int().positive(),
  engine: z.object({ name: z.string().min(1).max(64), version: z.string().min(1).max(64) }),
  gpu: gpuInfo.optional(),
  /** What the hub uses of the PC's `hello`; absent for one that was stored by an older hub. */
  maxConcurrency: z.number().int().positive().optional(),
  connectedAt: epochMs,
});
export type NodeInfo = z.infer<typeof nodeInfo>;

/** `GET /state`. `nodeInfo`, `metrics` and `inventory` are null until the connector has sent them. */
export const hubState = z.object({
  online: z.boolean(),
  paused: z.boolean(),
  nodeInfo: nodeInfo.nullable(),
  metrics: metricsPayload.extend({ receivedAt: epochMs }).nullable(),
  inventory: inventoryPayload.nullable(),
  queue: z.object({ inFlight: count, waiting: count }),
  /** Paused, and the connector has not confirmed yet that all models are unloaded. */
  unloadPending: z.boolean(),
});
export type HubState = z.infer<typeof hubState>;

/** `POST /pause` and `POST /resume`. */
export const pauseResponse = z.object({
  paused: z.boolean(),
  /** False when it was already so. */
  changed: z.boolean(),
});
export type PauseResponse = z.infer<typeof pauseResponse>;

/** `POST /ops`. A load needs what the model's requests use, or Ollama loads the model again. */
export const opsBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("load"), name: modelName, keepAlive, numCtx: tokenLimit }),
  z.object({ kind: z.enum(["pull", "delete", "unload"]), name: modelName }),
]);
export type OpsBody = z.infer<typeof opsBody>;

export const opsAccepted = z.object({ opId: uuid });
export type OpsAccepted = z.infer<typeof opsAccepted>;

/** `GET /ops/:opId`. Stored as `op:<opId>` in DO storage, without the progress (DATA_MODEL.md). */
export const opRecord = z
  .object({
    opId: uuid,
    kind: z.enum(["pull", "delete", "load", "unload"]),
    /** The model name. */
    target: modelName,
    status: z.enum(["running", "succeeded", "failed"]),
    /** Only while running. */
    progress: opProgressPayload.optional(),
    error: z.object({ code: internalCode, message: z.string().max(1000) }).optional(),
    startedAt: epochMs,
    finishedAt: epochMs.optional(),
  })
  .refine((r) => (r.status === "failed") === (r.error !== undefined), {
    error: "error is set exactly when status is failed",
    path: ["error"],
  });
export type OpRecord = z.infer<typeof opRecord>;

/** `GET /ops`: the last 24 hours, the newest first. */
export const opList = z.object({ items: z.array(opRecord) });
export type OpList = z.infer<typeof opList>;
