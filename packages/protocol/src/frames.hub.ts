import { z } from "zod";
import {
  encodeWith,
  parseWith,
  type FrameInputOf,
  type FrameOf,
  type FrameRegistry,
  type ParseResult,
} from "./envelope.js";
import { epochMs, keepAlive, modelName, tokenLimit } from "./limits.js";

// Frames sent by the hub to the connector (CONNECTOR_PROTOCOL.md §5, "Hub → Connector").

export const helloAckPayload = z.object({
  hubTime: epochMs,
  config: z.object({
    metricsIntervalMs: z.number().int().positive(),
    maxConcurrency: z.number().int().positive(),
  }),
});

/** Same limits as the public API (API.md §1); the Worker has already normalized the request. */
export const chatMessage = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

export const chatMessages = z.array(chatMessage).min(1).max(200);

const penalty = z.number().min(-2).max(2);

export const inferenceOptions = z.object({
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  maxTokens: tokenLimit,
  stop: z.array(z.string().min(1)).max(4).optional(),
  seed: z.number().int().optional(),
  presencePenalty: penalty.optional(),
  frequencyPenalty: penalty.optional(),
  numCtx: tokenLimit,
  think: z.boolean().optional(),
});

export const inferenceRequestPayload = z.object({
  model: modelName,
  messages: chatMessages,
  options: inferenceOptions,
  keepAlive,
});

export const cancelReason = z.enum(["client_disconnected", "timeout", "paused"]);

export const inferenceCancelPayload = z.object({ reason: cancelReason });

const modelTarget = z.object({ name: modelName });
/** `numCtx` is the context length the model's requests use; without it, the engine's default. */
export const modelLoadPayload = z.object({
  name: modelName,
  keepAlive,
  numCtx: tokenLimit.optional(),
});
const empty = z.object({});

export const hubFrames = {
  "hello.ack": { id: "none", payload: helloAckPayload },
  "inference.request": { id: "required", payload: inferenceRequestPayload },
  "inference.cancel": { id: "required", payload: inferenceCancelPayload },
  "model.pull": { id: "required", payload: modelTarget },
  "model.delete": { id: "required", payload: modelTarget },
  "model.load": { id: "required", payload: modelLoadPayload },
  "model.unload": { id: "required", payload: modelTarget },
  "model.unload_all": { id: "required", payload: empty },
  "op.cancel": { id: "required", payload: empty },
  "node.refresh": { id: "none", payload: empty },
} as const satisfies FrameRegistry;

export type HubFrame = FrameOf<typeof hubFrames>;
export type HubFrameInput = FrameInputOf<typeof hubFrames>;
export type HubFrameType = HubFrame["type"];

/** Used by the connector on every incoming hub message. */
export function parseHubFrame(text: string): ParseResult<HubFrame> {
  return parseWith<typeof hubFrames>(hubFrames, text);
}

/** Used by the hub to build every outgoing frame. Throws `FrameEncodeError`. */
export function encodeHubFrame(frame: HubFrameInput, now = Date.now()): string {
  return encodeWith(hubFrames, frame, now);
}
