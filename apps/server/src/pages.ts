import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { SECURITY_HEADERS } from "@llm-hub/worker/lib/security-headers";

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

interface Page {
  readonly body: Uint8Array<ArrayBuffer>;
  readonly headers: Readonly<Record<string, string>>;
}

/** What the app answers. The rest is the web app, as `run_worker_first` in wrangler.jsonc says for Cloudflare. */
export const isAppPath = (path: string): boolean =>
  path === "/health" || ["/api/", "/v1/", "/node/"].some((prefix) => path.startsWith(prefix));

/**
 * The files of the web app, answered like Cloudflare's static assets do. All are read once, at the start: a request
 * can only choose among them, and never reach another file.
 */
export class Pages {
  private readonly files = new Map<string, Page>();
  private readonly index: Page;

  constructor(folder: string) {
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name === "_headers") continue; // settings for Cloudflare
      const file = join(entry.parentPath, entry.name);
      const body = new Uint8Array(readFileSync(file));
      this.files.set(`/${relative(folder, file).split(sep).join("/")}`, {
        body,
        headers: {
          ...SECURITY_HEADERS,
          "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
          "Cache-Control": "public, max-age=0, must-revalidate",
          ETag: `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`,
        },
      });
    }
    const index = this.files.get("/index.html");
    if (index === undefined) throw new Error(`no index.html in ${folder}`);
    this.index = index;
  }

  answer(method: string, path: string, ifNoneMatch: string | null): Response {
    if (method !== "GET" && method !== "HEAD") {
      return new Response(null, {
        status: 405,
        headers: { ...SECURITY_HEADERS, Allow: "GET, HEAD" },
      });
    }
    // An address inside the web app, such as `/chat/…`: its own router takes over.
    const { body, headers } = this.files.get(path) ?? this.index;
    // The proxy makes a tag weak (`W/`) when it compresses the file.
    const known = ifNoneMatch?.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    if (known?.includes(headers.ETag ?? "") === true) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(method === "HEAD" ? null : body, {
      headers: { ...headers, "Content-Length": String(body.byteLength) },
    });
  }
}
