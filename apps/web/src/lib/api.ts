// Typed access to the Worker (API.md §2). Same origin only (ADR-003): the session cookie goes along
// by default, and the browser adds the `Origin` header the CSRF check needs.
import { z } from "zod";

/** An `/api` error (API.md §2 conventions), or a failure shaped like one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** From `Retry-After`, when the server sent it (lockout). */
    readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const ErrorBody = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function retryAfter(res: Response): number | undefined {
  const value = Number(res.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

async function errorFrom(res: Response): Promise<ApiError> {
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  const parsed = ErrorBody.safeParse(json);
  return parsed.success
    ? new ApiError(res.status, parsed.data.error.code, parsed.data.error.message, retryAfter(res))
    : new ApiError(res.status, "internal", `Unexpected response (${String(res.status)})`);
}

/** Throws an `ApiError` unless the answer is a success. */
async function request(
  method: Method,
  path: string,
  { body, signal }: { body?: unknown; signal?: AbortSignal | undefined },
): Promise<Response> {
  const init: RequestInit = { method, credentials: "same-origin", signal: signal ?? null };
  if (MUTATING.has(method)) {
    init.headers = { "Content-Type": "application/json" };
    if (body !== undefined) init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network", "The server could not be reached");
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

/** A POST whose answer is a stream. */
export async function apiStream(
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const res = await request("POST", path, { body, signal });
  if (res.body === null) {
    throw new ApiError(res.status, "internal", "Unexpected response from the server");
  }
  return res.body;
}

/**
 * Calls the API and parses the JSON answer with `schema` (no schema: expects no content).
 * Mutating requests always send `Content-Type: application/json` (the CSRF check requires it).
 */
export async function apiFetch<T>(
  method: Method,
  path: string,
  options: { body?: unknown; schema?: z.ZodType<T>; signal?: AbortSignal } = {},
): Promise<T> {
  const res = await request(method, path, options);
  if (options.schema === undefined) return undefined as T;
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(res.status, "internal", "Unexpected response from the server");
  }
  const parsed = options.schema.safeParse(json);
  if (!parsed.success)
    throw new ApiError(res.status, "internal", "Unexpected response from the server");
  return parsed.data;
}

/** The query part of an address, without the parameters that are not set. */
export function queryString(params: Readonly<Record<string, string | number | undefined>>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) query.set(name, String(value));
  }
  return query.toString();
}

// ── Auth (API.md "Auth") ────────────────────────────────────────────────────────────────────────

export const MeSchema = z.object({
  username: z.string(),
  mfaPassed: z.boolean(),
  totpEnabled: z.boolean(),
});
export type Me = z.infer<typeof MeSchema>;

const LoginSchema = z.object({ mfaRequired: z.literal(true), enrollmentRequired: z.boolean() });
const VerifySchema = z.object({ mfaPassed: z.literal(true) });
const EnrollSchema = z.object({ otpauthUrl: z.string(), secretBase32: z.string() });
const ConfirmSchema = z.object({ recoveryCodes: z.array(z.string()) });
const RevokedSchema = z.object({ revokedSessions: z.number() });

export type Enrollment = z.infer<typeof EnrollSchema>;

export const authApi = {
  /** The current session's user; `null` when not logged in (401). */
  async me(signal?: AbortSignal): Promise<Me | null> {
    try {
      return await apiFetch("GET", "/api/auth/me", {
        schema: MeSchema,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  login: (username: string, password: string) =>
    apiFetch("POST", "/api/auth/login", { body: { username, password }, schema: LoginSchema }),
  verify: (factor: { code: string } | { recoveryCode: string }) =>
    apiFetch("POST", "/api/auth/totp/verify", { body: factor, schema: VerifySchema }),
  enroll: () => apiFetch("POST", "/api/auth/totp/enroll", { schema: EnrollSchema }),
  confirmEnroll: (code: string) =>
    apiFetch("POST", "/api/auth/totp/enroll/confirm", { body: { code }, schema: ConfirmSchema }),
  logout: () => apiFetch<undefined>("POST", "/api/auth/logout"),
  changePassword: (currentPassword: string, newPassword: string) =>
    apiFetch("POST", "/api/auth/password", {
      body: { currentPassword, newPassword },
      schema: RevokedSchema,
    }),
  revokeOtherSessions: () =>
    apiFetch("POST", "/api/auth/sessions/revoke-others", { schema: RevokedSchema }),
};

/** A short, user-facing sentence for an error from the auth calls. */
export function authErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  switch (error.code) {
    case "invalid_credentials":
      return "That did not match. Check it and try again.";
    case "locked_out": {
      const minutes = Math.max(1, Math.ceil((error.retryAfterSec ?? 900) / 60));
      const wait = minutes < 60 ? `${String(minutes)} min` : `${String(Math.ceil(minutes / 60))} h`;
      return `Too many failed attempts. Try again in ${wait}.`;
    }
    case "unauthenticated":
      return "Your session has ended. Log in again.";
    case "validation_failed":
      return "Check the fields and try again.";
    case "network":
      return "The server could not be reached. Check your connection.";
    default:
      return error.message;
  }
}

/**
 * A user-facing sentence for an error from the other calls. The server's own messages say what is
 * wrong (a name in use, an unknown model), so they are shown as they are.
 */
export function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  switch (error.code) {
    case "unauthenticated":
      return "Your session has ended. Log in again.";
    case "network":
      return "The server could not be reached. Check your connection.";
    case "internal":
      return "Something went wrong on the server. Try again.";
    default:
      return error.message;
  }
}
