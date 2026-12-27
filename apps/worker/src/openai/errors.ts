// OpenAI-compatible error bodies for /v1 (API.md "/v1 error format and codes"), and the one table
// that maps internal (protocol) codes to public API codes, used by the Worker and the hub.
import type { InternalCode } from "@llm-hub/protocol";

export type OpenAiErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "rate_limit_error"
  | "server_error";

export interface OpenAiErrorBody {
  error: {
    message: string;
    type: OpenAiErrorType;
    param: string | null;
    code: string;
  };
}

/** The OpenAI `type` that goes with an HTTP status (API.md table). */
export function openAiErrorType(httpStatus: number): OpenAiErrorType {
  if (httpStatus === 401) return "authentication_error";
  if (httpStatus === 403) return "permission_error";
  if (httpStatus === 429) return "rate_limit_error";
  if (httpStatus >= 500) return "server_error";
  return "invalid_request_error";
}

export function openAiErrorBody(
  httpStatus: number,
  code: string,
  message: string,
  param?: string,
): OpenAiErrorBody {
  return { error: { message, type: openAiErrorType(httpStatus), param: param ?? null, code } };
}

export interface PublicError {
  readonly httpStatus: number;
  readonly code: string;
}

/** API.md "Internal code → public code". A cancel is logged as 499 (task 3.6). */
const PUBLIC_ERRORS: Readonly<Record<InternalCode, PublicError>> = {
  NODE_OFFLINE: { httpStatus: 503, code: "node_offline" },
  NODE_PAUSED: { httpStatus: 503, code: "node_paused" },
  NODE_DISCONNECTED: { httpStatus: 502, code: "node_disconnected" },
  QUEUE_FULL: { httpStatus: 503, code: "queue_full" },
  KEY_QUEUE_FULL: { httpStatus: 429, code: "key_queue_full" },
  QUEUE_TIMEOUT: { httpStatus: 503, code: "queue_timeout" },
  RATE_LIMITED: { httpStatus: 429, code: "rate_limited" },
  MODEL_NOT_FOUND: { httpStatus: 404, code: "model_not_found" },
  ENGINE_ERROR: { httpStatus: 502, code: "engine_error" },
  ENGINE_OOM: { httpStatus: 502, code: "engine_error" },
  PROTOCOL_ERROR: { httpStatus: 502, code: "engine_error" },
  OP_FAILED: { httpStatus: 502, code: "engine_error" },
  TIMEOUT_FIRST_TOKEN: { httpStatus: 504, code: "timeout" },
  TIMEOUT_IDLE: { httpStatus: 504, code: "timeout" },
  TIMEOUT_MAX_DURATION: { httpStatus: 504, code: "timeout" },
  CANCELLED: { httpStatus: 499, code: "cancelled" },
};

export function publicError(code: InternalCode): PublicError {
  return PUBLIC_ERRORS[code];
}

/** Engine failures get a fixed text: its own message is in Ollama's log. */
const ENGINE_MESSAGES: Partial<Readonly<Record<InternalCode, string>>> = {
  ENGINE_ERROR: "The model failed to generate a response",
  ENGINE_OOM: "The model ran out of GPU memory",
  MODEL_NOT_FOUND: "The node no longer has this model",
  PROTOCOL_ERROR: "The node could not process the request",
};

/** The message for the client; the hub's own messages (timeouts, offline) pass through. */
export function publicMessage(code: InternalCode, message: string): string {
  return ENGINE_MESSAGES[code] ?? message;
}
