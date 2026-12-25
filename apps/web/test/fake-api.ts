import { vi } from "vitest";
import type { Me } from "@/lib/api";

// A fake Worker for page tests: handlers keyed by `METHOD /path`, every call recorded.

export interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  headers: Headers;
  signal: AbortSignal | undefined;
}

type Handler = (call: Call) => Response | Promise<Response>;

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

export const apiError = (status: number, code: string, headers: Record<string, string> = {}) =>
  json({ error: { code, message: `${code} message` } }, status, headers);

export const FULL: Me = { username: "owner", mfaPassed: true, totpEnabled: true };
export const PENDING_VERIFY: Me = { username: "owner", mfaPassed: false, totpEnabled: true };
export const PENDING_ENROLL: Me = { username: "owner", mfaPassed: false, totpEnabled: false };

/** `GET /api/auth/me` answering as this user (null → 401). */
export const meAs =
  (me: Me | null): Handler =>
  () =>
    me === null ? apiError(401, "unauthenticated") : json(me);

export function fakeApi(handlers: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const call: Call = {
      method: init?.method ?? "GET",
      path: pathname,
      query: Object.fromEntries(searchParams),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
      headers: new Headers(init?.headers),
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const handler = handlers[`${call.method} ${call.path}`];
    if (handler === undefined) return apiError(404, "not_found");
    return handler(call);
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    calls,
    called: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key),
  };
}
