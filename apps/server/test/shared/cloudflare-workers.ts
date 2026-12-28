import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { openDatabase } from "../../src/db/open.js";
import { sqlDatabase } from "../../src/db/sqlite-d1.js";

// Takes the place of `cloudflare:workers` when the Worker's tests run on SQLite (vitest.shared.config.ts). Every test
// file has a database of its own.

const folder = mkdtempSync(join(tmpdir(), "llm-hub-shared-test-"));
const sqlite = openDatabase({
  file: join(folder, "hub.db"),
  migrations: fileURLToPath(new URL("../../../worker/migrations", import.meta.url).href),
});
afterAll(() => {
  sqlite.close();
  rmSync(folder, { recursive: true, force: true });
});

const database = sqlDatabase(sqlite);
const missing = (): never => {
  throw new Error(
    "this test needs Cloudflare: add its file to the list in vitest.shared.config.ts",
  );
};

export const env = {
  /** With two methods of D1 that only tests use. */
  DB: {
    ...database,
    prepare: (sql: string) => {
      const statement = database.prepare(sql);
      return Object.assign(statement, {
        first: async () => (await statement.all()).results[0] ?? null,
      });
    },
    exec: (sql: string) => {
      sqlite.exec(sql);
      return Promise.resolve();
    },
  },
  NODE_HUB: { idFromName: missing, get: missing },
  ASSETS: { fetch: missing },
  // Test values, as in the Worker's vitest.config.ts.
  NODE_TOKEN: "test-node-token-0123456789abcdef-0123456789",
  TOTP_ENC_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  API_KEY_PEPPER: "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=",
};
export const exports = { default: { fetch: missing } };
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- only a base class for NodeHub
export class DurableObject {}
