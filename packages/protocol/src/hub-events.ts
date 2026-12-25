import { z } from "zod";
import { internalCode } from "./codes.js";
import { finishReason, usage } from "./frames.connector.js";
import { count, uuid } from "./limits.js";

/**
 * The hub's internal inference event (CONNECTOR_PROTOCOL.md §9). Every output format is encoded from
 * these; the `events` format sends them as they are. A stream ends with exactly one `done` or `error`.
 */
export const hubEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), requestId: uuid, queueMs: count }),
  z
    .object({
      type: z.literal("delta"),
      content: z.string().optional(),
      reasoning: z.string().optional(),
    })
    .refine((d) => Boolean(d.content) || Boolean(d.reasoning), {
      error: "a delta needs non-empty content or reasoning",
    }),
  z.object({
    type: z.literal("done"),
    finishReason,
    usage,
    timings: z.object({
      queueMs: count,
      /** Measured by the hub: dequeue → first delta. */
      ttftMs: count.optional(),
      totalMs: count,
      loadMs: count.optional(),
      evalMs: count.optional(),
    }),
  }),
  z.object({
    type: z.literal("error"),
    code: internalCode,
    message: z.string().max(1000),
    retryable: z.boolean(),
  }),
]);

export type HubEvent = z.infer<typeof hubEvent>;
