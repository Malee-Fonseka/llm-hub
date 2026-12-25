import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { AppError } from "../../errors.js";
import { readText } from "../../lib/read-text.js";
import { KNOWN_BROWSER_COOKIE } from "../../middleware/session-auth.js";
import type { RequestInfo } from "../../services/auth.js";
import { decodeCursor } from "../../services/paging.js";
import type { AppEnv } from "../../types.js";

// Request parsing shared by the `/api` routes (API.md "Conventions").

const BODY_MAX_CHARS = 16 * 1024;

/** 400 `validation_failed`; `fields` names the fields at fault, never their values. */
export const invalidRequest = (
  fields: readonly string[],
  message = "Invalid request body",
): AppError =>
  new AppError({
    code: "validation_failed",
    httpStatus: 400,
    message,
    ...(fields.length === 0 ? {} : { details: { fields } }),
  });

export async function readBody<T>(
  c: Context<AppEnv>,
  schema: z.ZodType<T>,
  maxChars = BODY_MAX_CHARS,
): Promise<T> {
  // A character has at most 3 bytes (those with 4 count as two characters).
  const text = await readText(c.req.raw, maxChars * 3);
  if (text === undefined || text.length > maxChars) throw invalidRequest(["(body)"]);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw invalidRequest(["(body)"]);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw invalidRequest([
      ...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(body)")),
    ]);
  }
  return parsed.data;
}

/** Query parameters, checked against `schema`. */
export function readQuery<T>(c: Context<AppEnv>, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    throw invalidRequest(
      [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(query)"))],
      "Invalid query parameters",
    );
  }
  return parsed.data;
}

/** Epoch milliseconds in a query, up to the year 2286. `abort`: no range check on a bad one. */
export const timestamp = z
  .string()
  .regex(/^\d{1,13}$/, { abort: true })
  .transform(Number);

/** A period in a query: `from` is included, `to` is not. Use with `.refine(...atMostDays(n))`. */
export const period = { from: timestamp, to: timestamp };

/** Arguments for `refine`: a period that is not empty and not too long. */
export const atMostDays = (days: number) =>
  [
    ({ from, to }: { from: number; to: number }) => to > from && to - from <= days * 86_400_000,
    { path: ["to"] as PropertyKey[] },
  ] as const;

const PAGE_MAX = 100;

/** `?limit=50&cursor=<nextCursor of the page before>` (API.md "Conventions"). */
export const pageQuery = {
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.number().min(1).max(PAGE_MAX))
    .default(50),
  cursor: z
    .string()
    .max(100)
    .transform((text, ctx) => {
      const cursor = decodeCursor(text);
      if (cursor !== undefined) return cursor;
      ctx.addIssue({ code: "custom", message: "Not a cursor" });
      return z.NEVER;
    })
    .optional(),
};

/** A URL-decoded path parameter, checked against `schema`. */
export function readParam<T>(c: Context<AppEnv>, name: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(c.req.param(name));
  if (!parsed.success) throw invalidRequest([name], `Invalid ${name} in the URL`);
  return parsed.data;
}

export function requestInfo(c: Context<AppEnv>): RequestInfo {
  return {
    ip: c.req.header("cf-connecting-ip") ?? "unknown",
    userAgent: c.req.header("user-agent"),
    knownBrowser: getCookie(c, KNOWN_BROWSER_COOKIE),
  };
}
