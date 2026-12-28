import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url).href);

// The Worker's own tests a second time: in Node, with an SQLite file instead of D1. A new test file takes part by itself.

/** They talk to the Durable Object. For the hub on Node: task 13.4. */
const WITH_HUB = [
  "chat",
  "enqueue",
  "http-surface",
  "hub-ops",
  "log-guard",
  "model-ops",
  "node",
  "node-audit",
  "node-pause",
  "presets",
  "together",
  "usage",
  "v1",
];
/** About Cloudflare's runtime and settings. */
const CLOUDFLARE_ONLY = ["env", "read-text", "runtime"];

export default defineConfig({
  root: path("../worker"),
  cacheDir: path("./node_modules/.vite-shared"),
  resolve: {
    alias: {
      "cloudflare:workers": path("./test/shared/cloudflare-workers.ts"),
      "cloudflare:test": path("./test/shared/cloudflare-test.ts"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      ...[...WITH_HUB, ...CLOUDFLARE_ONLY].map((name) => `test/${name}.test.ts`),
    ],
    setupFiles: ["./test/log-guard.ts"],
    // Two need the hub; three count the rows that D1 says it read, which SQLite does not tell.
    testNamePattern:
      /^(?!with the real hub > |indexes > (reads only the period|uses an index for every filter|follows the audit log's index))/,
  },
});
