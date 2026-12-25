// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// public/_headers is copied into dist and applied by Cloudflare to every SPA asset.
const file = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");

/** Header lines that belong to the `/*` block, as `name → value`. */
function headersForAllPaths(text: string): Map<string, string> {
  const result = new Map<string, string>();
  let inBlock = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (!line.startsWith(" ")) {
      inBlock = line.trim() === "/*";
      continue;
    }
    if (!inBlock) continue;
    const colon = line.indexOf(":");
    result.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return result;
}

// Exact values from SECURITY.md §8 (also checked on Worker responses in apps/worker/test).
const EXPECTED: readonly (readonly [string, string])[] = [
  [
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; " +
      "base-uri 'none'; form-action 'self'; object-src 'none'",
  ],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "no-referrer"],
  ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
  ["Strict-Transport-Security", "max-age=31536000"],
];

describe("public/_headers (SECURITY §8)", () => {
  const headers = headersForAllPaths(file);

  it.each(EXPECTED)("sets %s on every path", (name, value) => {
    expect(headers.get(name)).toBe(value);
  });

  it("sets nothing else", () => {
    expect([...headers.keys()].sort()).toStrictEqual(EXPECTED.map(([name]) => name).sort());
  });
});
