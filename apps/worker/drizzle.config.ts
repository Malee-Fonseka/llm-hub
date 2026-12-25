import { defineConfig } from "drizzle-kit";

// `pnpm db:generate` writes SQL migrations for wrangler (`migrations_dir` in wrangler.jsonc).
// Generation only: migrations are applied with `wrangler d1 migrations apply`, never drizzle-kit.
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./migrations",
});
