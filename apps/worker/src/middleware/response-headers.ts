import type { Context } from "hono";

/**
 * Sets headers on the response of `c` after `next()`. Responses that come from `fetch` (assets,
 * Durable Object stubs) have immutable headers; those are copied into a new Response first.
 * WebSocket upgrades (101) are left untouched: they carry no document to protect.
 */
export function setResponseHeaders(c: Context, headers: Readonly<Record<string, string>>): void {
  if (c.res.status === 101) return;
  try {
    for (const [name, value] of Object.entries(headers)) c.res.headers.set(name, value);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    const copy = new Response(c.res.body, c.res);
    for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
    c.res = copy;
  }
}
