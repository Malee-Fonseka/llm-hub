import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "page/**/*.test.ts"],
    setupFiles: ["./test/log-guard.ts"],
  },
});
