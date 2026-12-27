import { z } from "zod";

/** Protocol version carried in every frame (`v`) and in the `X-Protocol-Version` header. */
export const PROTOCOL_VERSION = 1;

/** The most requests that may run at once, whatever the PC asks for (`hello`). */
export const CONCURRENCY_MAX = 8;

/** Largest frame either side may send, in UTF-8 bytes (CONNECTOR_PROTOCOL.md §1). Larger → 4413. */
export const FRAME_MAX_BYTES = 1024 * 1024;

/** Model names accepted anywhere in the protocol (SECURITY.md §12). */
export const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;

/** Ollama keep-alive values the hub may send: `-1` (forever), `0` (unload now), or `30s` / `5m` / `1h`. */
export const KEEP_ALIVE_PATTERN = /^(-1|0|\d{1,6}[smh])$/;

export const modelName = z.string().regex(MODEL_NAME_PATTERN);
export const keepAlive = z.string().regex(KEEP_ALIVE_PATTERN);

/** The longest context and answer that a request may ask for, in tokens. */
export const CONTEXT_MAX = 131_072;
export const tokenLimit = z.number().int().positive().max(CONTEXT_MAX);

/** Correlation ids (`requestId`, `opId`) and other ids are UUIDs (UUIDv7 in practice). */
export const uuid = z.uuid();

/** Timestamps are UTC epoch milliseconds, as integers. */
export const epochMs = z.number().int().nonnegative();

/** Durations and counters are non-negative integers (milliseconds, tokens, bytes). */
export const count = z.number().int().nonnegative();

/**
 * True when `text` is larger than {@link FRAME_MAX_BYTES} in UTF-8.
 * Cheap for normal frames: a UTF-16 code unit takes 1–3 UTF-8 bytes (a surrogate pair takes 4 for
 * two units), so the exact count is needed only when the length is close to the limit.
 */
export function exceedsFrameLimit(text: string): boolean {
  if (text.length > FRAME_MAX_BYTES) return true;
  if (text.length * 3 <= FRAME_MAX_BYTES) return false;
  return new TextEncoder().encode(text).byteLength > FRAME_MAX_BYTES;
}
