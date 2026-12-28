// NodeHub constants (CONNECTOR_PROTOCOL.md §2, §5).

/** The connector must send `hello` this long after the socket opens, or it is closed with 4408. */
export const HELLO_TIMEOUT_MS = 10_000;

/** Online while the last pong (or the connect, before the first ping) is younger than this. */
export const PRESENCE_WINDOW_MS = 60_000;

/** How often the connector reports its load. Sent in `hello.ack`. */
export const METRICS_INTERVAL_MS = 30_000;

/** The tag of the connector socket (`ctx.acceptWebSocket(ws, [CONNECTOR_TAG])`). */
export const CONNECTOR_TAG = "connector";

/** Requests allowed to wait (not counting the ones running). */
export const MAX_WAITING = 8;

/** Of these, the most that one API key may take (D25), so that others still get a place. */
export const MAX_WAITING_PER_KEY = MAX_WAITING / 2;

/** `retryAfterSec` sent with QUEUE_FULL and KEY_QUEUE_FULL (API.md: `Retry-After: 10`). */
export const QUEUE_FULL_RETRY_AFTER_SEC = 10;

/**
 * The longest answer, thinking included. The largest context (131,072 tokens) has about half of it, so
 * only a PC that does not stop writing gets here. D1 takes at most 2 MB in a row.
 */
export const ANSWER_MAX_BYTES = 1_000_000;

/**
 * What may wait in memory for a client that does not read, above it the client is cut off. One answer:
 * about 17,000 pieces, which is more than two minutes of a fast model, so a short gap in a phone's
 * connection does no harm.
 */
export const UNREAD_MAX_BYTES = 4_000_000;
/** The same for all answers together. A Durable Object has 128 MB. */
export const UNREAD_TOTAL_MAX_BYTES = 32_000_000;

/**
 * Connections per minute that are written to `audit_log`; the rest are only in the Worker's log. The
 * connector waits longer after each failure, so only a wrong one gets here.
 */
export const AUDITED_CONNECTIONS_PER_MINUTE = 5;

/** Model operations that may be open at once, with the one the connector runs. */
export const MAX_OPEN_OPS = 10;

/** How long an ended model operation can still be looked up. */
export const OP_KEEP_MS = 24 * 60 * 60_000;

/**
 * How often a chat stream gets a comment line. The runtime tells the hub that a client has gone only
 * when something is written, and a model can be silent for a minute (loading, or queued). It takes about
 * four writes, so a stop arrives after about 2 s.
 */
export const KEEP_ALIVE_MS = 500;

/** Default limits; an `/enqueue` body may only shorten them (`timeouts`). */
export const DEFAULT_TIMEOUTS = {
  /** Enqueue → dispatch. */
  queueMs: 60_000,
  /** Dispatch → first delta (includes loading the model). */
  firstTokenMs: 120_000,
  /** Between two deltas. */
  idleMs: 30_000,
  /** Dispatch → end. */
  maxMs: 600_000,
} as const;
