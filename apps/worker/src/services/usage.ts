import type { EnqueueBody, HubEvent, RequestSource } from "@llm-hub/protocol";
import type { AppError } from "../errors.js";
import { errorText, log } from "../log.js";
import { publicError } from "../openai/errors.js";
import { estimateTokens, tokensOfBytes } from "./context.js";
import type {
  AuthenticatedKey,
  ChatAnswer,
  RequestLogEntry,
  UsageCharge,
  UsageStore,
} from "./ports.js";

// The `request_logs` row of a request (DATA_MODEL "Usage and metrics"). NodeHub writes it for the
// requests it accepted, the Worker for those it refused (ADR-015). Never holds prompt or response
// text: only the fields named here are copied. The answer of a chat goes to `messages` in the same
// batch.

/** How a request the hub accepted ended. */
export interface RequestEnd {
  readonly body: EnqueueBody;
  /** Absent when the client cancelled. */
  readonly terminal: Extract<HubEvent, { type: "done" | "error" }> | undefined;
  /** Time in the queue, also when it never left it. */
  readonly queueMs: number;
  readonly ttftMs: number | undefined;
  readonly totalMs: number;
  /** How much the model wrote, thinking included. Undefined when the PC never got the request. */
  readonly writtenBytes: number | undefined;
  /** What the model wrote, also when it did not finish. Only for a request with `record.chat`. */
  readonly answer?: { readonly content: string; readonly reasoning: string };
}

/** The key of a `key_usage_monthly` row: `YYYY-MM`, UTC. */
export const usageMonth = (at: number): string => new Date(at).toISOString().slice(0, 7);

/** Tokens per second of generating, without loading the model or reading the prompt. */
export const tokensPerSec = (
  completionTokens: number | null | undefined,
  evalMs: number | null | undefined,
): number | null => (completionTokens && evalMs ? completionTokens / (evalMs / 1000) : null);

type Outcome = Pick<RequestLogEntry, "status" | "httpStatus" | "errorCode">;

function outcome(terminal: RequestEnd["terminal"]): Outcome {
  if (terminal?.type === "done") return { status: "ok", httpStatus: 200, errorCode: null };
  // The status of what went wrong, also when a stream had already started with 200.
  const { httpStatus, code } = publicError(terminal?.code ?? "CANCELLED");
  return { status: terminal === undefined ? "cancelled" : "error", httpStatus, errorCode: code };
}

/**
 * What an unfinished request costs the key: the PC worked for it, so leaving before the end must not make
 * it free. Not more than a finished one could have cost.
 */
function estimatedTokens({ body, writtenBytes }: RequestEnd): number {
  if (writtenBytes === undefined) return 0;
  const { numCtx, maxTokens } = body.options;
  const prompt = body.messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  return Math.min(prompt, numCtx) + Math.min(tokensOfBytes(writtenBytes), maxTokens);
}

/** The row and the key's monthly usage, or undefined for a request without `record`. */
export function endedUsage(
  end: RequestEnd,
): { readonly entry: RequestLogEntry; readonly charge: UsageCharge | undefined } | undefined {
  const { body, terminal } = end;
  const { record, apiKeyId } = body;
  if (record === undefined) return undefined;
  // The engine reports counts only at the end, so the row of an unfinished request has none.
  const done = terminal?.type === "done" ? terminal : undefined;
  const { promptTokens = null, completionTokens = null } = done?.usage ?? {};
  const { loadMs = null, evalMs = null } = done?.timings ?? {};
  return {
    entry: {
      id: body.requestId,
      at: record.at,
      source: record.source,
      appId: record.appId ?? null,
      apiKeyId: apiKeyId ?? null,
      requestedModel: record.requestedModel,
      model: body.model,
      stream: body.output.format !== "openai-json",
      ...outcome(terminal),
      promptTokens,
      completionTokens,
      queueMs: end.queueMs,
      ttftMs: end.ttftMs ?? null,
      totalMs: end.totalMs,
      loadMs,
      evalMs,
      tokensPerSec: tokensPerSec(completionTokens, evalMs),
    },
    charge:
      apiKeyId === undefined
        ? undefined
        : {
            apiKeyId,
            month: usageMonth(record.at),
            tokens:
              done === undefined
                ? estimatedTokens(end)
                : done.usage.promptTokens + done.usage.completionTokens,
          },
  };
}

const ANSWER_STATUS = { ok: "complete", cancelled: "cancelled", error: "error" } as const;

/**
 * The assistant message of a chat, or undefined for any other request. Also undefined for a new
 * version of an answer that got no text: the old one stays.
 */
export function endedAnswer(end: RequestEnd): ChatAnswer | undefined {
  const { body, answer } = end;
  const { record, output } = body;
  if (record?.chat === undefined || answer === undefined) return undefined;
  const { messageId, conversationId, replyTo, replaces } = record.chat;
  if (replaces !== undefined && answer.content.trim() === "") return undefined;
  return {
    id: messageId,
    conversationId,
    replyTo,
    replaces,
    content: answer.content,
    reasoning: answer.reasoning === "" ? null : answer.reasoning,
    model: body.model,
    status: ANSWER_STATUS[outcome(end.terminal).status],
    truncated: output.format === "chat" && output.truncated,
    requestId: body.requestId,
    createdAt: record.at,
  };
}

/** Writes what NodeHub knows when a request ends. Never throws. */
export async function recordEnd(store: UsageStore, end: RequestEnd): Promise<void> {
  const usage = endedUsage(end);
  if (usage === undefined) return;
  await logged(usage.entry.id, store.ended(usage.entry, usage.charge, endedAnswer(end)));
}

/** A request with a valid body that the hub never accepted. */
export interface Refusal {
  readonly requestId: string;
  readonly at: number;
  readonly totalMs: number;
  readonly source: RequestSource;
  /** Undefined for the dashboard's own requests. */
  readonly key: Pick<AuthenticatedKey, "apiKeyId" | "appId"> | undefined;
  readonly requestedModel: string;
  /** Undefined when it was not found, or the lookup failed. */
  readonly model: string | undefined;
  readonly stream: boolean;
  readonly error: AppError;
}

/** Writes a refusal; it does not count as use of the key. Never throws. */
export async function recordRefusal(store: UsageStore, refusal: Refusal): Promise<void> {
  const { requestId: id, at, key, error } = refusal;
  const entry: RequestLogEntry = {
    id,
    at,
    source: refusal.source,
    appId: key?.appId ?? null,
    apiKeyId: key?.apiKeyId ?? null,
    requestedModel: refusal.requestedModel,
    model: refusal.model ?? null,
    stream: refusal.stream,
    status: "error",
    httpStatus: error.httpStatus,
    errorCode: error.code,
    promptTokens: null,
    completionTokens: null,
    queueMs: null,
    ttftMs: null,
    totalMs: refusal.totalMs,
    loadMs: null,
    evalMs: null,
    tokensPerSec: null,
  };
  await logged(id, store.refused(entry));
}

/** A lost row must not affect the client's answer. */
async function logged(requestId: string, write: Promise<void>): Promise<void> {
  try {
    await write;
  } catch (error) {
    log("error", "usage.write_failed", { requestId, errorMessage: errorText(error) });
  }
}
