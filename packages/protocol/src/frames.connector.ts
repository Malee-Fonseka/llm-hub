import { z } from "zod";
import { internalCode } from "./codes.js";
import {
  encodeWith,
  parseWith,
  type FrameInputOf,
  type FrameOf,
  type FrameRegistry,
  type ParseResult,
} from "./envelope.js";
import { count, epochMs, modelName } from "./limits.js";

// Frames sent by the connector to the hub (CONNECTOR_PROTOCOL.md §5, "Connector → Hub").

const label = z.string().min(1).max(128);

export const gpuInfo = z.object({
  name: z.string().min(1).max(256),
  vramTotalMb: count,
});

export const helloPayload = z.object({
  nodeId: label,
  connectorVersion: z.string().min(1).max(64),
  engine: z.object({ name: z.literal("ollama"), version: z.string().min(1).max(64) }),
  gpu: gpuInfo.optional(),
  /** Requests the PC can run at once; without it, one. The hub allows at most `CONCURRENCY_MAX`. */
  maxConcurrency: z.number().int().positive().optional(),
});

export const inventoryModel = z.object({
  name: modelName,
  sizeBytes: count,
  family: label.optional(),
  parameterSize: z.string().min(1).max(32).optional(),
  quantization: z.string().min(1).max(32).optional(),
  contextLength: z.number().int().positive().optional(),
  capabilities: z.array(z.string().min(1).max(64)).max(32).optional(),
  /** Epoch ms; the connector converts Ollama's ISO date. */
  modifiedAt: epochMs,
});

export const inventoryPayload = z.object({
  models: z.array(inventoryModel).max(1000),
});

/** Every GPU field is optional: `nvidia-smi` reports `[N/A]` for some fields on laptops (PROTO §8). */
export const gpuMetrics = z.object({
  utilPct: z.number().min(0).max(100).optional(),
  vramUsedMb: count.optional(),
  vramTotalMb: count.optional(),
  tempC: z.number().min(-50).max(150).optional(),
  powerW: z.number().nonnegative().optional(),
});

export const metricsPayload = z.object({
  gpu: gpuMetrics.optional(),
  loaded: z
    .array(z.object({ name: modelName, vramMb: count, expiresAt: epochMs.optional() }))
    .max(100),
});

/** At least one of `content` / `reasoning` is non-empty: the connector does not send empty chunks. */
export const deltaPayload = z
  .object({ content: z.string().optional(), reasoning: z.string().optional() })
  .refine((d) => Boolean(d.content) || Boolean(d.reasoning), {
    error: "a delta needs non-empty content or reasoning",
  });

export const finishReason = z.enum(["stop", "length", "cancelled"]);

export const usage = z.object({ promptTokens: count, completionTokens: count });

export const donePayload = z.object({
  finishReason,
  usage,
  timings: z.object({
    loadMs: count.optional(),
    promptEvalMs: count.optional(),
    evalMs: count.optional(),
    totalMs: count,
  }),
});

export const errorPayload = z.object({
  code: internalCode,
  message: z.string().max(1000),
  retryable: z.boolean(),
});

export const opProgressPayload = z.object({
  status: z.string().min(1).max(256),
  completed: count.optional(),
  total: count.optional(),
});

export const opResultPayload = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), code: internalCode, message: z.string().max(1000) }),
]);

export const connectorFrames = {
  hello: { id: "none", payload: helloPayload },
  "node.inventory": { id: "none", payload: inventoryPayload },
  "node.metrics": { id: "none", payload: metricsPayload },
  "inference.delta": { id: "required", payload: deltaPayload },
  "inference.done": { id: "required", payload: donePayload },
  "inference.error": { id: "required", payload: errorPayload },
  "op.progress": { id: "required", payload: opProgressPayload },
  "op.result": { id: "required", payload: opResultPayload },
} as const satisfies FrameRegistry;

export type ConnectorFrame = FrameOf<typeof connectorFrames>;
export type ConnectorFrameInput = FrameInputOf<typeof connectorFrames>;
export type ConnectorFrameType = ConnectorFrame["type"];

/** Used by the hub on every incoming connector message. */
export function parseConnectorFrame(text: string): ParseResult<ConnectorFrame> {
  return parseWith<typeof connectorFrames>(connectorFrames, text);
}

/** Used by the connector to build every outgoing frame. Throws `FrameEncodeError`. */
export function encodeConnectorFrame(frame: ConnectorFrameInput, now = Date.now()): string {
  return encodeWith(connectorFrames, frame, now);
}
