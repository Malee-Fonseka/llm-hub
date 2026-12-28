import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url).href);

// The Worker's own tests a second time: in Node, with an SQLite file instead of D1 and the
// hub of this package instead of the Durable Object. A new test file takes part by itself.

/** About Cloudflare's runtime and settings. */
const CLOUDFLARE_ONLY = ["env", "runtime"];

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
    exclude: [...configDefaults.exclude, ...CLOUDFLARE_ONLY.map((name) => `test/${name}.test.ts`)],
    setupFiles: ["./test/log-guard.ts"],
    // The first lists all tables, and here the hub has one, too. The others count the rows that D1 says it read,
    // which SQLite does not tell.
    testNamePattern:
      /^(?!migrations > create exactly the tables|indexes > (reads only the period|uses an index for every filter|follows the audit log's index))/,
  },
});
