import { z } from "zod";
import { apiFetch, queryString } from "@/lib/api";

// The PC's state and usage numbers (API.md "Node", "Usage & logs"). Answers are checked; unknown
// fields are dropped.

const GpuSchema = z.object({
  utilPct: z.number().optional(),
  vramUsedMb: z.number().optional(),
  vramTotalMb: z.number().optional(),
  tempC: z.number().optional(),
  powerW: z.number().optional(),
});
export type Gpu = z.infer<typeof GpuSchema>;

const NodeSchema = z.object({
  online: z.boolean(),
  paused: z.boolean(),
  unloadPending: z.boolean(),
  lastSeenAt: z.number().nullable(),
  metrics: z.object({ receivedAt: z.number(), gpu: GpuSchema.nullable() }).nullable(),
  loadedModels: z.array(
    z.object({ name: z.string(), vramMb: z.number(), expiresAt: z.number().optional() }),
  ),
  queue: z.object({ inFlight: z.number(), waiting: z.number() }),
  nodeInfo: z.object({ maxConcurrency: z.number().optional() }).nullable(),
});
export type NodeStatus = z.infer<typeof NodeSchema>;

const TotalsSchema = z.object({
  requests: z.number(),
  errors: z.number(),
  cancelled: z.number(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  coldStarts: z.number(),
  avgTokensPerSec: z.number().nullable(),
});
export type UsageTotals = z.infer<typeof TotalsSchema>;
const BucketSchema = TotalsSchema.extend({ key: z.string().nullable() });
export type UsageBucket = z.infer<typeof BucketSchema>;
const SummarySchema = z.object({ buckets: z.array(BucketSchema), totals: TotalsSchema });

export const nodeApi = {
  status: (signal: AbortSignal) => apiFetch("GET", "/api/node", { schema: NodeSchema, signal }),
  pause: () => apiFetch("POST", "/api/node/pause", { schema: NodeSchema }),
  resume: () => apiFetch("POST", "/api/node/resume", { schema: NodeSchema }),
};

export const usageApi = {
  summary: (
    params: { from: number; to: number; utcOffset: number; groupBy: "day" | "model" },
    signal: AbortSignal,
  ) =>
    apiFetch("GET", `/api/usage/summary?${queryString({ ...params })}`, {
      schema: SummarySchema,
      signal,
    }),
};
