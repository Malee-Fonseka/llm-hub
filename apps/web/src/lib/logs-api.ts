import { z } from "zod";
import { apiFetch, queryString } from "@/lib/api";

// The request log and the audit log (API.md "Usage & logs"), newest first, in pages. Neither holds
// prompts or answers.

export const STATUSES = ["ok", "error", "cancelled"] as const;
/** `playground` was removed in version 2; its rows stay for up to 90 days. */
const SOURCES = ["api", "chat", "playground", "system"] as const;
/** The sources to filter by. */
export const SOURCE_FILTERS = ["api", "chat", "system"] as const;

const RequestSchema = z.object({
  id: z.string(),
  at: z.number(),
  source: z.enum(SOURCES),
  appId: z.string().nullable(),
  requestedModel: z.string(),
  model: z.string().nullable(),
  status: z.enum(STATUSES),
  errorCode: z.string().nullable(),
  httpStatus: z.number(),
  stream: z.boolean(),
  promptTokens: z.number().nullable(),
  completionTokens: z.number().nullable(),
  queueMs: z.number().nullable(),
  loadMs: z.number().nullable(),
  ttftMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  tokensPerSec: z.number().nullable(),
});
export type RequestEntry = z.infer<typeof RequestSchema>;

const AuditSchema = z.object({
  id: z.string(),
  at: z.number(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  details: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .nullable(),
  ip: z.string().nullable(),
});
export type AuditEntry = z.infer<typeof AuditSchema>;

/** The tabs of the audit log. */
export type AuditCategory = "security" | "changes" | "pc";

const page = <T>(item: z.ZodType<T>) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export interface RequestQuery {
  readonly from: number;
  readonly to: number;
  readonly appId?: string | undefined;
  readonly model?: string | undefined;
  readonly status?: string | undefined;
  readonly source?: string | undefined;
}

export const logsApi = {
  requests: (query: RequestQuery, cursor: string | undefined, signal: AbortSignal) =>
    apiFetch("GET", `/api/usage/requests?${queryString({ ...query, cursor })}`, {
      schema: page(RequestSchema),
      signal,
    }),
  audit: (category: AuditCategory, cursor: string | undefined, signal: AbortSignal) =>
    apiFetch("GET", `/api/audit?${queryString({ category, limit: 50, cursor })}`, {
      schema: page(AuditSchema),
      signal,
    }),
};
