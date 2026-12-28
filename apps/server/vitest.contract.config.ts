import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url).href);

// The tests of a running llm-hub a second time, against the container's built program behind a proxy (ADR-017). A new
// test file takes part by itself.

/** They look at scripts, documents, workflows and D1, not at a running llm-hub. */
const NOT_ABOUT_A_SITE = ["db-backup", "docs", "migrations", "no-settings", "workflows"];

export default defineConfig({
  root: path(".."),
  cacheDir: path("./node_modules/.vite-contract"),
  test: {
    include: ["worker/contract/**/*.test.ts", "server/test/contract/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      ...NOT_ABOUT_A_SITE.map((name) => `worker/contract/${name}.test.ts`),
    ],
    globalSetup: ["server/test/contract/build.ts"],
    setupFiles: ["server/test/contract/on-container.ts"],
    testTimeout: 20_000,
  },
});
