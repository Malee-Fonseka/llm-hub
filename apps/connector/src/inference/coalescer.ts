export interface DeltaText {
  readonly content?: string;
  readonly reasoning?: string;
}

/** How long deltas are merged before being sent (CONNECTOR_PROTOCOL.md §5: at most 50 ms). */
export const COALESCE_WINDOW_MS = 50;

/**
 * Merges engine deltas that arrive within `windowMs` into one `inference.delta`, to send fewer
 * frames. The window starts at the first buffered delta. Call `flush()` before `done`; empty deltas
 * are dropped.
 */
export class DeltaCoalescer {
  private content = "";
  private reasoning = "";
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly emit: (delta: DeltaText) => void,
    private readonly windowMs = COALESCE_WINDOW_MS,
  ) {}

  push(delta: DeltaText): void {
    this.content += delta.content ?? "";
    this.reasoning += delta.reasoning ?? "";
    if (this.content === "" && this.reasoning === "") return;
    this.timer ??= setTimeout(() => {
      this.flush();
    }, this.windowMs);
  }

  /** Sends whatever is buffered now. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.content === "" && this.reasoning === "") return;
    const delta: DeltaText = {
      ...(this.content === "" ? {} : { content: this.content }),
      ...(this.reasoning === "" ? {} : { reasoning: this.reasoning }),
    };
    this.content = "";
    this.reasoning = "";
    this.emit(delta);
  }

  /** Drops whatever is buffered (after a cancel or an error). */
  discard(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.content = "";
    this.reasoning = "";
  }
}
