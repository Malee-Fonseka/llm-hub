import type { IncomingMessage } from "node:http";

// Any website that is open on this PC can send requests to a port of this PC (SECURITY §12). There is
// no login, so these checks decide who may read.

const LOCAL_NAMES = ["localhost", "127.0.0.1", "[::1]"];

export interface Refusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const forbidden = (message: string): Refusal => ({ status: 403, code: "forbidden", message });

/** Every value of a header: Node keeps only the first `Host` of two. */
function valuesOf(request: IncomingMessage, name: string): string[] {
  const { rawHeaders } = request;
  return rawHeaders.filter((_, i) => i % 2 === 1 && rawHeaders[i - 1]?.toLowerCase() === name);
}

/** Somebody follows a link to this address, in a tab of its own: not a picture, frame or script. */
const isOpenedAsPage = (request: IncomingMessage): boolean =>
  valuesOf(request, "sec-fetch-mode").join() === "navigate" &&
  valuesOf(request, "sec-fetch-dest").join() === "document";

/**
 * Why this request gets no answer, or undefined when it comes from this PC and its own page.
 * `linkable`: links on other websites may lead here. Only for the page itself, which holds no numbers.
 */
export function refusal(
  request: IncomingMessage,
  port: number,
  linkable: boolean,
): Refusal | undefined {
  // A foreign name that points at this PC (DNS rebinding) arrives with that name.
  const [host = "", ...more] = valuesOf(request, "host");
  const isLocal = LOCAL_NAMES.some(
    (name) => host === `${name}:${String(port)}` || (port === 80 && host === name),
  );
  if (!isLocal || more.length > 0) return forbidden("Open this address as localhost");
  // Browsers say which page asks. Another port of this PC is another site too.
  if (valuesOf(request, "origin").some((origin) => origin !== `http://${host}`)) {
    return forbidden("Not for other websites");
  }
  const isForeign = valuesOf(request, "sec-fetch-site").some(
    (site) => site !== "same-origin" && site !== "none",
  );
  if (isForeign && !(linkable && isOpenedAsPage(request))) {
    return forbidden("Not for other websites");
  }
  if (request.method !== "GET") {
    return { status: 405, code: "method_not_allowed", message: "Only GET" };
  }
  return undefined;
}
