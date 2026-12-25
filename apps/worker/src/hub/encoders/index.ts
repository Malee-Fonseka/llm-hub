import type { EnqueueOutput, HubEvent } from "@llm-hub/protocol";
import { completionChunks, completionJson } from "../../openai/completion.js";
import { chatEvents } from "./chat.js";
import { encodeEventsFormat } from "./events.js";

// Output formats the hub builds for the client (ADR-015).

export interface ResponseEncoder {
  readonly contentType: string;
  /**
   * True: the response waits for the first text, and an error before it becomes a JSON rejection
   * with its own status. False: the response starts at once and errors are part of the stream.
   */
  readonly deferred: boolean;
  /** Text to send for an event; "" for none. One encoder serves one request. */
  encode(event: HubEvent): string;
  /** Text without a meaning, for a stream that has started. Without it nothing is sent. */
  readonly keepAlive?: string;
}

const SSE = "text/event-stream; charset=utf-8";

/** The encoder for one request. */
export function encoderFor(
  output: EnqueueOutput,
  request: { readonly requestId: string; readonly now: number },
): ResponseEncoder {
  const info = (model: string) => ({
    requestId: request.requestId,
    created: Math.floor(request.now / 1000),
    model,
  });
  switch (output.format) {
    case "events":
      return { contentType: SSE, deferred: false, encode: encodeEventsFormat };
    case "openai-sse":
      return {
        contentType: SSE,
        deferred: true,
        encode: completionChunks(info(output.publicModel), output.includeUsage),
      };
    case "openai-json":
      return {
        contentType: "application/json; charset=utf-8",
        deferred: true,
        encode: completionJson(info(output.publicModel)),
      };
    case "chat":
      return {
        contentType: SSE,
        deferred: false,
        keepAlive: ": waiting\n\n", // a comment in SSE
        encode: chatEvents({
          requestId: request.requestId,
          messageId: output.messageId,
          truncated: output.truncated,
        }),
      };
  }
}
