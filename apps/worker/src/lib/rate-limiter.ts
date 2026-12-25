// Per-API-key request rate limit (ADR-011): a sliding one-minute window kept in memory, so it
// resets when the DO is evicted (accepted for one user). Pure: the time is passed in.

export const RATE_WINDOW_MS = 60_000;

export type RateCheck =
  { readonly ok: true } | { readonly ok: false; readonly retryAfterSec: number };

export class RateLimiter {
  /** Key → times of accepted requests within the window, oldest first. */
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly windowMs = RATE_WINDOW_MS) {}

  /** Whether one more request fits under `limit` per window. Does not record it. */
  check(key: string, limit: number, now: number): RateCheck {
    const recent = this.prune(key, now);
    if (recent.length < limit) return { ok: true };
    // The window frees a slot when the oldest hit that keeps it full ages out.
    const freesAt = (recent[recent.length - limit] ?? now) + this.windowMs;
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((freesAt - now) / 1000)) };
  }

  record(key: string, now: number): void {
    const recent = this.prune(key, now);
    recent.push(now);
    this.hits.set(key, recent);
  }

  private prune(key: string, now: number): number[] {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length === 0) this.hits.delete(key);
    else this.hits.set(key, recent);
    return recent;
  }
}
