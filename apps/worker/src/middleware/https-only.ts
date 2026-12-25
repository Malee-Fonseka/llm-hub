import type { MiddlewareHandler } from "hono";
import { AppError } from "../errors.js";
import type { AppEnv } from "../types.js";

// D13 (SECURITY §8): the API, the public /v1 API and the node endpoint refuse plain http with 403
// `https_required`, without a redirect (a redirect would already have sent the credentials in clear
// text). Pages and /health are not covered: they carry no credentials.

/** Hosts allowed over plain http: `wrangler dev`, and the connector in Docker reaching it. */
export const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "host.docker.internal",
]);

const COVERED_PREFIXES = ["/api", "/v1", "/node"] as const;

export function isHttpsOnlyPath(path: string): boolean {
  return COVERED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * True when the client reached us over plain http. Either signal counts: the request URL's scheme,
 * or Cloudflare's `CF-Visitor: {"scheme":"http"}` header (in case the URL shows the scheme of the
 * hop to the Worker rather than the visitor's). A header that does not parse is ignored.
 */
export function isPlainHttp(url: URL, cfVisitor: string | undefined): boolean {
  if (url.protocol === "http:") return true;
  if (cfVisitor === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(cfVisitor);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as Record<string, unknown>).scheme === "http"
    );
  } catch {
    return false; // not JSON: no signal either way
  }
}

export const httpsRequiredError = (): AppError =>
  new AppError({
    code: "https_required",
    httpStatus: 403,
    message: "HTTPS is required",
  });

/** Runs before any auth, so credentials sent over http are never checked (or accepted). */
export function httpsOnly(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (isHttpsOnlyPath(c.req.path)) {
      const url = new URL(c.req.url);
      if (!LOCAL_HOSTS.has(url.hostname) && isPlainHttp(url, c.req.header("cf-visitor"))) {
        throw httpsRequiredError();
      }
    }
    await next();
  };
}
