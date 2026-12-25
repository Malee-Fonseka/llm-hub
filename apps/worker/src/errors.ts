// The one error type services throw (CLAUDE.md "Errors"). The error middleware maps it to the
// OpenAI shape on /v1 and to `{ error: { code, message, details? } }` everywhere else.

export interface AppErrorInit {
  /** Lower-case API error code, e.g. `not_found`, `validation_failed` (API.md). */
  code: string;
  httpStatus: number;
  /** Safe to show to the client: never include secrets or user content. */
  message: string;
  retryable?: boolean;
  /** Extra data for `/api` clients (for example validation issues). */
  details?: Readonly<Record<string, unknown>>;
  /** The request field at fault, reported as `param` on /v1. */
  param?: string;
  /** Sent as the `Retry-After` header (seconds). */
  retryAfterSec?: number;
}

export class AppError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly param: string | undefined;
  readonly retryAfterSec: number | undefined;

  constructor(init: AppErrorInit) {
    super(init.message);
    this.name = "AppError";
    this.code = init.code;
    this.httpStatus = init.httpStatus;
    this.retryable = init.retryable ?? false;
    this.details = init.details;
    this.param = init.param;
    this.retryAfterSec = init.retryAfterSec;
  }
}

/** The hub's answer to a request whose response never started (PROTO §9). */
export class HubError extends AppError {
  /** The hub had accepted the request, so it writes the `request_logs` row, not the Worker. */
  readonly logged: boolean;

  constructor(init: AppErrorInit & { logged: boolean }) {
    super(init);
    this.logged = init.logged;
  }
}

export const notFoundError = (): AppError =>
  new AppError({ code: "not_found", httpStatus: 404, message: "Not found" });

export const internalError = (): AppError =>
  new AppError({ code: "internal", httpStatus: 500, message: "Internal server error" });

/** D1 failed or is over its daily limit (API.md `storage_unavailable`). */
export const storageUnavailable = (): AppError =>
  new AppError({
    code: "storage_unavailable",
    httpStatus: 503,
    message: "Storage is temporarily unavailable",
    retryable: true,
  });
