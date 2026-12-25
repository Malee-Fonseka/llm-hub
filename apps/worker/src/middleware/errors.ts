// Maps every error once (CLAUDE.md "Errors"): OpenAI shape on /v1, `{ error: { code, message } }`
// everywhere else. Unknown errors are logged and become 500 `internal`; their message never
// reaches the client.
import type { Context, ErrorHandler, NotFoundHandler } from "hono";
import { AppError, internalError, notFoundError } from "../errors.js";
import { errorText, log } from "../log.js";
import { openAiErrorBody } from "../openai/errors.js";
import type { AppEnv } from "../types.js";

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Readonly<Record<string, unknown>>;
  };
}

export function isV1Path(path: string): boolean {
  return path === "/v1" || path.startsWith("/v1/");
}

export function apiErrorBody(error: AppError): ApiErrorBody {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
}

export function errorResponse(c: Context<AppEnv>, error: AppError): Response {
  const body = isV1Path(c.req.path)
    ? openAiErrorBody(error.httpStatus, error.code, error.message, error.param)
    : apiErrorBody(error);
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
  if (error.retryAfterSec !== undefined) headers["Retry-After"] = String(error.retryAfterSec);
  return new Response(JSON.stringify(body), { status: error.httpStatus, headers });
}

export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  if (err instanceof AppError) return errorResponse(c, err);
  log("error", "unhandled_error", {
    requestId: c.get("requestId"),
    errorName: err.name,
    // Messages of our own and library errors, without the values of a failed query.
    errorMessage: errorText(err),
  });
  return errorResponse(c, internalError());
};

export const notFoundHandler: NotFoundHandler<AppEnv> = (c) => errorResponse(c, notFoundError());
