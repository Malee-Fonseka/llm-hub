import { defineConfig } from "vitest/config";

// These tests run in Node, unlike `test/`, which runs inside workerd (vitest.config.ts). Those that talk to a running
// llm-hub start the real Worker here, and the container's program in apps/server/vitest.contract.config.ts.
export default defineConfig({
  test: {
    include: ["contract/**/*.test.ts"],
    setupFiles: ["contract/on-cloudflare.ts"],
    testTimeout: 20_000,
  },
});
