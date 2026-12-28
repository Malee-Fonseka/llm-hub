import { defineConfig } from "vitest/config";

// The image and Caddy as an installation runs them. Needs Docker, so it is not part of `pnpm test`; CI runs it.
export default defineConfig({
  test: {
    include: ["test/image/*.test.ts"],
    setupFiles: ["./test/log-guard.ts"],
    testTimeout: 30_000,
    hookTimeout: 600_000, // builds the image
  },
});
