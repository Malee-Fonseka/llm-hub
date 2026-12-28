import { isPlainHttp, LOCAL_HOSTS } from "../middleware/https-only.js";
import type { Visit } from "../types.js";

/** What Cloudflare tells about a visitor. It sets these headers itself, over whatever the visitor sent. */
export function cloudflareVisit({ url: address, headers }: Request): Visit {
  const url = new URL(address);
  const plain = isPlainHttp(url, headers.get("cf-visitor") ?? undefined);
  return {
    ip: headers.get("cf-connecting-ip") ?? undefined,
    origin: url.origin,
    secure: !plain || LOCAL_HOSTS.has(url.hostname),
  };
}
