import { z } from "zod";

/** Internal error codes (CONNECTOR_PROTOCOL.md §5). Mapped to public API codes in API.md. */
export const INTERNAL_CODES = [
  "NODE_OFFLINE",
  "NODE_PAUSED",
  "NODE_DISCONNECTED",
  "QUEUE_FULL",
  "KEY_QUEUE_FULL",
  "QUEUE_TIMEOUT",
  "RATE_LIMITED",
  "MODEL_NOT_FOUND",
  "ENGINE_ERROR",
  "ENGINE_OOM",
  "TIMEOUT_FIRST_TOKEN",
  "TIMEOUT_IDLE",
  "TIMEOUT_MAX_DURATION",
  "CANCELLED",
  "PROTOCOL_ERROR",
  "OP_FAILED",
] as const;

export const internalCode = z.enum(INTERNAL_CODES);
export type InternalCode = z.infer<typeof internalCode>;

/**
 * What the connector does when the hub closes its socket with a code: reconnect with backoff, exit
 * non-zero (Docker's restart loop makes the problem visible), or stay running without reconnecting.
 */
export type CloseAction = "reconnect" | "exit" | "stay_down";

export interface CloseCodeInfo {
  readonly code: number;
  readonly reason: string;
  readonly meaning: string;
  readonly action: CloseAction;
}

/** WebSocket close codes (CONNECTOR_PROTOCOL.md §5). The `reason` is sent as the close reason. */
export const CLOSE_CODES = {
  normal: { code: 1000, reason: "normal", meaning: "normal close", action: "reconnect" },
  // D1: exiting would make Docker restart the old connector, which then replaces the new one, and
  // so on. Staying up without reconnecting leaves the newer connector alone.
  replaced: {
    code: 4000,
    reason: "replaced",
    meaning: "replaced by a newer connection",
    action: "stay_down",
  },
  protocolError: {
    code: 4400,
    reason: "protocol_error",
    meaning: "protocol error (bad frame)",
    action: "reconnect",
  },
  unauthorized: { code: 4401, reason: "unauthorized", meaning: "bad node token", action: "exit" },
  helloTimeout: {
    code: 4408,
    reason: "hello_timeout",
    meaning: "no hello within 10 s",
    action: "reconnect",
  },
  frameTooLarge: {
    code: 4413,
    reason: "frame_too_large",
    meaning: "frame over 1 MiB",
    action: "reconnect",
  },
  versionUnsupported: {
    code: 4426,
    reason: "version_unsupported",
    meaning: "protocol version unsupported",
    action: "exit",
  },
} as const satisfies Readonly<Record<string, CloseCodeInfo>>;

/**
 * The connector's action for a close code. Codes not in the table (for example 1006, an abnormal
 * close with no frame) mean the connection was lost, so the connector reconnects with backoff.
 */
export function closeAction(code: number): CloseAction {
  const info = Object.values(CLOSE_CODES).find((c) => c.code === code);
  return info?.action ?? "reconnect";
}
