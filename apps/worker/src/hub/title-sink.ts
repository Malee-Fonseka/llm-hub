import type { HubEvent } from "@llm-hub/protocol";
import { cleanTitle } from "../services/title.js";
import type { EventSink } from "./inference.js";

/** Reads the answer to a `titleRequest`. A failed one is ignored: the chat keeps its title. */
export class TitleSink implements EventSink {
  private text = "";

  constructor(private readonly found: (title: string) => void) {}

  event(event: HubEvent): void {
    if (event.type === "delta") this.text += event.content ?? "";
    if (event.type !== "done") return;
    const title = cleanTitle(this.text, event.finishReason === "length");
    if (title !== undefined) this.found(title);
  }

  close(): void {
    // Nobody is waiting for the end.
  }
}
