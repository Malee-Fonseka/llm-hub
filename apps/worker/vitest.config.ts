import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/** The node token tests use; set explicitly so tests never depend on a local `.dev.vars`. */
export const TEST_NODE_TOKEN = "test-node-token-0123456789abcdef-0123456789";
/** 32 bytes 0x00..0x1f, base64. Test-only. */
export const TEST_TOTP_ENC_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
/** 32 bytes 0x20..0x3f, base64. Test-only. */
export const TEST_API_KEY_PEPPER = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=";

// Tests run inside the Workers runtime (workerd) with the bindings from wrangler.jsonc:
// local D1, the NodeHub Durable Object and the assets binding. The D1 migrations are read here
// (in Node) and applied by test/apply-migrations.ts before each test file.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            NODE_TOKEN: TEST_NODE_TOKEN,
            TOTP_ENC_KEY: TEST_TOTP_ENC_KEY,
            API_KEY_PEPPER: TEST_API_KEY_PEPPER,
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/apply-migrations.ts", "./test/log-guard.ts"],
    },
  };
});
