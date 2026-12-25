import { PRESENCE_WINDOW_MS } from "./config.js";

// Node presence, computed on read with no timers (CONNECTOR_PROTOCOL.md §2).

export interface PresenceInput {
  /** An open connector socket exists. */
  readonly socketOpen: boolean;
  /** When `hello` arrived on that socket; null before it. */
  readonly helloAt: number | null;
  readonly connectedAt: number;
  /** `getWebSocketAutoResponseTimestamp`: the last `pong`, null before the first `ping`. */
  readonly lastPongAt: number | null;
  readonly now: number;
}

/**
 * Online = an open socket that has sent `hello`, whose last pong (or the connect itself, before the
 * first ping) is younger than the presence window. Before `hello` the node cannot take requests.
 */
export function isOnline(input: PresenceInput, windowMs = PRESENCE_WINDOW_MS): boolean {
  if (!input.socketOpen || input.helloAt === null) return false;
  const lastSign = input.lastPongAt ?? input.connectedAt;
  return input.now - lastSign < windowMs;
}
