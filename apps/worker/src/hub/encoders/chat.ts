import type { HubEvent } from "@llm-hub/protocol";
import { publicError, publicMessage } from "../../openai/errors.js";
import { tokensPerSec } from "../../services/usage.js";

// The dashboard's chat stream (API.md §2): `event: <type>` + `data: <JSON>`. Pure.

export interface ChatStreamInfo {
  readonly requestId: string;
  readonly messageId: string;
  /** Older messages were left out to fit the model's context. */
  readonly truncated: boolean;
}

const sse = (type: HubEvent["type"], data: unknown): string =>
  `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

export function chatEvents(info: ChatStreamInfo): (event: HubEvent) => string {
  const { requestId, messageId, truncated } = info;
  return (event) => {
    switch (event.type) {
      case "start":
        return sse("start", { requestId, messageId, queueMs: event.queueMs, truncated });
      case "delta": {
        const { content, reasoning } = event;
        return sse("delta", { content, reasoning }); // JSON leaves out what is undefined
      }
      case "done": {
        const { finishReason, usage, timings } = event;
        return sse("done", {
          finishReason,
          usage,
          timings: {
            ttftMs: timings.ttftMs,
            totalMs: timings.totalMs,
            tokensPerSec: tokensPerSec(usage.completionTokens, timings.evalMs),
          },
        });
      }
      case "error": {
        const message = publicMessage(event.code, event.message);
        return sse("error", { code: publicError(event.code).code, message });
      }
    }
  };
}
