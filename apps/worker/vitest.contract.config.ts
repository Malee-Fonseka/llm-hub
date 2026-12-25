import { defineConfig } from "vitest/config";

// The contract test runs in Node and talks to the Worker over HTTP, unlike `test/`, which runs
// inside workerd (vitest.config.ts).
export default defineConfig({
  test: {
    include: ["contract/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
