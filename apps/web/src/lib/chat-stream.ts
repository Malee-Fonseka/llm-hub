import { z } from "zod";
import { ApiError } from "@/lib/api";

// The answer of a chat as it is written (API.md "SPA chat SSE format"). `EventSource` cannot send a
// POST body, so the stream is read here.

const events = {
  start: z.object({ messageId: z.string(), truncated: z.boolean() }),
  delta: z.object({ content: z.string().optional(), reasoning: z.string().optional() }),
  done: z.object({
    finishReason: z.string(),
    usage: z.object({ completionTokens: z.number() }),
    timings: z.object({
      /** Missing for an answer without a word. */
      ttftMs: z.number().optional(),
      totalMs: z.number(),
      tokensPerSec: z.number().nullable(),
    }),
  }),
  error: z.object({ code: z.string(), message: z.string() }),
};
type Type = keyof typeof events;
export type ChatEvent = { [T in Type]: { type: T } & z.infer<(typeof events)[T]> }[Type];

const unreadable = () => new ApiError(0, "internal", "Unexpected answer from the server");

function parseBlock(block: string): ChatEvent {
  const [first = "", second = ""] = block.split("\n");
  const type = first.slice("event: ".length) as Type;
  if (!Object.hasOwn(events, type)) throw unreadable();
  let data: unknown;
  try {
    data = JSON.parse(second.slice("data: ".length));
  } catch {
    throw unreadable();
  }
  const parsed = events[type].safeParse(data);
  if (!parsed.success) throw unreadable();
  return { type, ...parsed.data } as ChatEvent; // the schema belongs to `type`
}

/** Ends after `done` or `error`. Throws when the stream stops before, or cannot be read. */
export async function* readChatStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatEvent, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const blocks = text.split("\n\n");
      text = blocks.pop() ?? "";
      for (const block of blocks) {
        if (block.startsWith(":")) continue; // a comment: the server checks that we are still here
        const event = parseBlock(block);
        yield event;
        if (event.type === "done" || event.type === "error") return;
      }
    }
  } catch (error) {
    if (error instanceof ApiError || (error instanceof DOMException && error.name === "AbortError"))
      throw error;
    throw new ApiError(0, "interrupted", "The connection was lost while the model was answering.");
  } finally {
    // Tells the server to stop when the reader gave up; does nothing after the end.
    await reader.cancel().catch(() => undefined);
  }
  throw new ApiError(0, "interrupted", "The connection was lost while the model was answering.");
}
