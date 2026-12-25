import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** Runs wrangler through node and its own entry file: no shell, so paths with spaces are safe. */
export function runWrangler(args: readonly string[], cwd?: string): string {
  return execFileSync(process.execPath, [wranglerEntry(), ...args], {
    encoding: "utf8",
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    stdio: "pipe",
    maxBuffer: 1024 ** 3, // a backup reads whole tables
    ...(cwd === undefined ? {} : { cwd }),
  });
}

/** What wrangler printed before it failed. */
export function wranglerOutput(error: unknown): string {
  const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };
  return [stdout, stderr].filter((text) => typeof text === "string").join("\n");
}

function wranglerEntry(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
}
