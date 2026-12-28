import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { LOCAL_HOSTS } from "@llm-hub/worker/middleware/https-only";
import type { Visit } from "@llm-hub/worker/types";

/** A proxy adds what it saw at the end. What stands before that may come from the visitor. */
const lastOf = (header: string | string[] | undefined): string | undefined =>
  header?.toString().split(",").at(-1)?.trim();

/**
 * What is known about a visitor (SECURITY §8). With https there is exactly one proxy, the installation's own, and its
 * word counts. A site on `http://localhost` has none, so there nobody else may say who is visiting.
 */
export function visitOf(origin: string, { headers, socket }: IncomingMessage): Visit {
  if (origin.startsWith("http:")) {
    // A program that sends its key to another name of this machine does so over the network, unprotected.
    const host = URL.parse(`http://${headers.host ?? ""}`)?.hostname ?? "";
    return { ip: socket.remoteAddress, origin, secure: LOCAL_HOSTS.has(host) };
  }
  const ip = lastOf(headers["x-forwarded-for"]) ?? "";
  return {
    ip: isIP(ip) === 0 ? undefined : ip,
    origin,
    secure: lastOf(headers["x-forwarded-proto"]) === "https",
  };
}
