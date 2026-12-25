import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "jsdom",
    // One process per core makes the pages so slow that waiting for them times out. Half is also faster.
    maxWorkers: "50%",
    include: ["test/**/*.test.{ts,tsx}"],
  },
});
