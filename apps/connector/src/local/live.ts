import type { LoadedModel } from "../engine/adapter.js";
import type { HubStatus } from "../hub/client.js";
import type { RunningRequest } from "../inference/runner.js";
import type { GpuReading } from "../metrics/nvidia-smi.js";

export const LIVE_EVERY_MS = 1_000;
export const MAX_ERRORS = 10;

/** The last thing that went wrong. Codes only: texts can hold parts of a prompt. */
export interface LiveError {
  /** The latest time, when it happened several times in a row. */
  readonly at: number;
  readonly source: "hub" | "request";
  /** An error code, or for the hub the close code of the connection or the HTTP status. */
  readonly code: string;
  readonly model?: string;
  readonly count: number;
}

/** One update of `/live` (API.md §5). */
export interface LiveState {
  readonly at: number;
  readonly hub: HubStatus;
  /** Null when the card cannot be read. */
  readonly gpu: GpuReading | null;
  /** Null when Ollama does not answer. */
  readonly loaded: readonly LoadedModel[] | null;
  readonly running: readonly RunningRequest[];
  /** Newest first. */
  readonly errors: readonly LiveError[];
}

/** The last errors since the connector was started. */
export class RecentErrors {
  private errors: readonly LiveError[] = [];

  add(error: Omit<LiveError, "count">): void {
    const [last, ...older] = this.errors;
    const repeated =
      last?.source === error.source && last.code === error.code && last.model === error.model;
    this.errors = repeated
      ? [{ ...error, count: last.count + 1 }, ...older]
      : [{ ...error, count: 1 }, ...this.errors].slice(0, MAX_ERRORS);
  }

  get list(): readonly LiveError[] {
    return this.errors;
  }
}

export interface LiveFeedDeps {
  readonly gpu: () => Promise<GpuReading | undefined>;
  /** Null when Ollama does not answer. */
  readonly loaded: () => Promise<readonly LoadedModel[] | null>;
  /** What is known without asking anybody. */
  readonly now: () => Pick<LiveState, "at" | "hub" | "running" | "errors">;
  readonly everyMs?: number;
}

/**
 * Reads the card and Ollama once a second while somebody watches, once for all of them. A slow reader
 * does not hold up the rest: each update has the newest values there are.
 */
export class LiveFeed {
  private readonly watchers = new Set<(state: LiveState) => void>();
  private timer: NodeJS.Timeout | undefined;
  private gpu: GpuReading | null = null;
  private loaded: readonly LoadedModel[] | null = null;
  private readingGpu = false;
  private readingLoaded = false;

  constructor(private readonly deps: LiveFeedDeps) {}

  get size(): number {
    return this.watchers.size;
  }

  /** Returns the function that ends it. */
  watch(watcher: (state: LiveState) => void): () => void {
    this.watchers.add(watcher);
    if (this.timer === undefined) {
      this.gpu = null;
      this.loaded = null;
      void this.read();
      this.timer = setInterval(() => {
        const state = this.state();
        for (const each of this.watchers) each(state);
        void this.read();
      }, this.deps.everyMs ?? LIVE_EVERY_MS);
    }
    return () => {
      this.watchers.delete(watcher);
      if (this.watchers.size > 0) return;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  private state(): LiveState {
    return { ...this.deps.now(), gpu: this.gpu, loaded: this.loaded };
  }

  private async read(): Promise<void> {
    const gpu = async () => {
      if (this.readingGpu) return;
      this.readingGpu = true;
      this.gpu = (await this.deps.gpu()) ?? null;
      this.readingGpu = false;
    };
    const loaded = async () => {
      if (this.readingLoaded) return;
      this.readingLoaded = true;
      this.loaded = await this.deps.loaded();
      this.readingLoaded = false;
    };
    await Promise.all([gpu(), loaded()]);
  }
}
