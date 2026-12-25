import type { EnqueueBody } from "@llm-hub/protocol";
import { utf8Bytes } from "../lib/encoding.js";

// Which messages of a chat the model gets (ARCHITECTURE §5). Pure. The engine cuts a chat that does
// not fit without saying so; cutting it here lets the UI show it.

type EngineMessage = EnqueueBody["messages"][number];

export interface HistoryMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface ContextInput {
  /** Candidates, most specific first: the request's, the preset's, the model's. */
  readonly systemPrompts: readonly (string | null | undefined)[];
  /** Oldest first; the last one is what the model answers. */
  readonly history: readonly HistoryMessage[];
  /** `num_ctx` of the request, in tokens. */
  readonly contextLength: number;
  /** The longest answer, in tokens. */
  readonly maxTokens: number;
}

export interface Context {
  readonly messages: EngineMessage[];
  /** Something the owner wrote or read was left out, or the last message is too long by itself. */
  readonly truncated: boolean;
}

/** For what the estimate gets wrong. */
const SAFETY_MARGIN = 256;
/** The markers around a message in the model's own format. */
const TOKENS_PER_MESSAGE = 4;
/** The most `chatMessages` in the protocol takes, with the system prompt. */
const MAX_MESSAGES = 200;

/**
 * There is no tokenizer in the Worker. English has about 4 characters per token; other scripts have
 * fewer, and more bytes per character, so counting bytes is closer for them.
 */
export const tokensOfBytes = (bytes: number): number => Math.ceil(bytes / 4);

export const estimateTokens = (content: string): number =>
  tokensOfBytes(utf8Bytes(content).byteLength) + TOKENS_PER_MESSAGE;

const isBlank = (text: string): boolean => text.trim() === "";

export function buildContext(input: ContextInput): Context {
  const { contextLength, maxTokens } = input;
  const system = input.systemPrompts.find((text) => typeof text === "string" && !isBlank(text));
  // An answer that failed or was stopped before its first word.
  const history = input.history.filter((m) => m.role === "user" || !isBlank(m.content));

  // The longest answer may be as long as the whole context; the chat keeps at least half.
  const reserved = Math.min(maxTokens, Math.floor(contextLength / 2));
  let left = contextLength - reserved - SAFETY_MARGIN;
  let room = MAX_MESSAGES;
  if (system) {
    left -= estimateTokens(system);
    room -= 1;
  }

  // Newest first, without gaps: stop at the first message that does not fit.
  let first = history.length;
  while (first > 0 && room > 0) {
    const message = history[first - 1];
    if (message === undefined) break; // `first` is in range
    left -= estimateTokens(message.content);
    if (left < 0) break;
    first -= 1;
    room -= 1;
  }

  const truncated = first > 0;
  const last = history.length - 1;
  if (truncated) {
    // Some models answer badly when a chat starts with an answer.
    while (first < last && history[first]?.role === "assistant") first += 1;
    first = Math.min(first, last); // the last message is always sent
  }

  return {
    messages: [
      ...(system ? [{ role: "system" as const, content: system }] : []),
      ...history.slice(first).map(({ role, content }) => ({ role, content })),
    ],
    truncated,
  };
}
