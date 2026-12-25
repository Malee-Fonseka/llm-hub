/** Reconnect backoff (CONNECTOR_PROTOCOL.md §3): exponential with full jitter. */
export interface BackoffPolicy {
  readonly baseMs: number;
  readonly factor: number;
  readonly capMs: number;
  /** A connection that stayed up this long resets the attempt counter. */
  readonly stableResetMs: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  baseMs: 1_000,
  factor: 2,
  capMs: 60_000,
  stableResetMs: 60_000,
};

/**
 * Delay before reconnect attempt number `attempt` (0 for the first retry): a uniformly random value
 * in `[0, min(cap, base × factor^attempt))`. `random` returns a value in `[0, 1)`.
 */
export function backoffDelay(
  attempt: number,
  random: () => number,
  policy: BackoffPolicy = DEFAULT_BACKOFF,
): number {
  const ceiling = Math.min(policy.capMs, policy.baseMs * policy.factor ** attempt);
  return Math.floor(random() * ceiling);
}
