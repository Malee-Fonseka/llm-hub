import type { HubEvent } from "@llm-hub/protocol";

/** The `events` format (PROTO §9): raw `HubEvent`s as SSE, `event: <type>` + `data: <JSON>`. */
export function encodeEventsFormat(event: HubEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
