import type { HubEvent } from "@llm-hub/protocol";
import { openAiErrorBody, publicError, publicMessage } from "./errors.js";

// OpenAI `chat.completion` output (API.md §1), built by the hub from its events (ADR-015). Pure:
// each encoder turns one request's events into text, "" meaning nothing to send yet. Reasoning
// text is dropped on /v1.

export interface CompletionInfo {
  readonly requestId: string;
  /** Epoch seconds. */
  readonly created: number;
  /** What the client asked for (alias or name). */
  readonly model: string;
}

type DoneEvent = Extract<HubEvent, { type: "done" }>;

/** `cancelled` only follows a cancel, when nobody reads the answer any more. */
const finishReason = (event: DoneEvent): "stop" | "length" =>
  event.finishReason === "length" ? "length" : "stop";

const usage = ({ usage: u }: DoneEvent) => ({
  prompt_tokens: u.promptTokens,
  completion_tokens: u.completionTokens,
  total_tokens: u.promptTokens + u.completionTokens,
});

const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;

/** `chat.completion.chunk` SSE: role, content deltas, finish, usage if asked for, `[DONE]`. */
export function completionChunks(
  info: CompletionInfo,
  includeUsage: boolean,
): (event: HubEvent) => string {
  const head = {
    id: `chatcmpl-${info.requestId}`,
    object: "chat.completion.chunk",
    created: info.created,
    model: info.model,
  };
  const choice = (delta: Record<string, string>, finish: string | null = null): string =>
    sse({ ...head, choices: [{ index: 0, delta, finish_reason: finish }] });

  let opened = false;
  const open = (): string => {
    if (opened) return "";
    opened = true;
    return choice({ role: "assistant", content: "" });
  };

  return (event) => {
    switch (event.type) {
      case "start":
        return "";
      case "delta":
        // Reasoning opens the stream too, so the client knows the model has started.
        return open() + (event.content ? choice({ content: event.content }) : "");
      case "done":
        return (
          open() +
          choice({}, finishReason(event)) +
          (includeUsage ? sse({ ...head, choices: [], usage: usage(event) }) : "") +
          "data: [DONE]\n\n"
        );
      case "error": {
        const { httpStatus, code } = publicError(event.code);
        return sse(openAiErrorBody(httpStatus, code, publicMessage(event.code, event.message)));
      }
    }
  };
}

/** One `chat.completion` JSON, sent when the model is done. */
export function completionJson(info: CompletionInfo): (event: HubEvent) => string {
  const parts: string[] = [];
  return (event) => {
    if (event.type === "delta" && event.content) parts.push(event.content);
    if (event.type !== "done") return "";
    return JSON.stringify({
      id: `chatcmpl-${info.requestId}`,
      object: "chat.completion",
      created: info.created,
      model: info.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: parts.join("") },
          finish_reason: finishReason(event),
        },
      ],
      usage: usage(event),
    });
  };
}
