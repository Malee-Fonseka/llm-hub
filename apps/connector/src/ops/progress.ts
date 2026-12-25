import type { PullProgress } from "../engine/adapter.js";

/** `op.progress` is sent at most twice a second (CONNECTOR_PROTOCOL.md §5). */
export const PROGRESS_INTERVAL_MS = 500;

/** Sends the first progress at once, then the newest one per interval. */
export class ProgressThrottle {
  private timer: NodeJS.Timeout | undefined;
  private newest: PullProgress | undefined;

  constructor(
    private readonly emit: (progress: PullProgress) => void,
    private readonly intervalMs = PROGRESS_INTERVAL_MS,
  ) {}

  push(progress: PullProgress): void {
    if (this.timer !== undefined) {
      this.newest = progress;
      return;
    }
    this.emit(progress);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const { newest } = this;
      this.newest = undefined;
      if (newest !== undefined) this.push(newest);
    }, this.intervalMs);
  }

  /** Drops what was not sent: the result follows. */
  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.newest = undefined;
  }
}
