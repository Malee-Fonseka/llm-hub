import { errorText, log } from "@llm-hub/worker/log";

/** 03:00 UTC, as the cron in wrangler.jsonc. */
const HOUR_UTC = 3;
const DAY_MS = 24 * 60 * 60_000;
/** The first run, for a machine that is off at night. Not at once: a start should be quick. */
export const AFTER_START_MS = 60_000;
/** A timer does not count the time that a machine sleeps, so the clock is read at least this often. */
const LONGEST_WAIT_MS = 60 * 60_000;

export function nextRunAt(now: number): number {
  const today = Math.floor(now / DAY_MS) * DAY_MS + HOUR_UTC * 60 * 60_000;
  return today > now ? today : today + DAY_MS;
}

/** Runs `work` shortly after the start and then every night. */
export class Daily {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly work: () => Promise<void>) {
    this.wait(Date.now() + AFTER_START_MS);
  }

  private wait(at: number): void {
    if (this.stopped) return;
    const ms = Math.min(Math.max(at - Date.now(), 0), LONGEST_WAIT_MS);
    this.timer = setTimeout(() => {
      if (Date.now() < at) this.wait(at);
      else this.running = this.run();
    }, ms);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    try {
      await this.work();
    } catch (error) {
      log("error", "cleanup.failed", { error: errorText(error) });
    }
    this.wait(nextRunAt(Date.now()));
  }

  /** Resolves when a run that has begun is over. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
