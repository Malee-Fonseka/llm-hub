import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { webCrypto } from "../src/adapters/crypto.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { appService, keyService, sessionService } from "../src/composition.js";
import { dbFor } from "../src/db/client.js";
import { modelAliases, models } from "../src/db/schema.js";
import { AdminRepository } from "../src/repositories/admin.js";
import type { ApiKeySettings } from "../src/services/ports.js";

// The real Worker on a local port, with its own secrets and an empty database in a temporary
// place: neither `.dev.vars` nor the local development database is used.

export const MODEL = "qwen3:1.7b";
export const OTHER_MODEL = "gemma3:1b";
export const ALIAS = "chat-default";

const base64Key = () => randomBytes(32).toString("base64");

export async function startWorker() {
  const nodeToken = base64Key();
  const server = createTestHarness({
    workers: [
      {
        configPath: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href),
        secrets: {
          NODE_TOKEN: nodeToken,
          TOTP_ENC_KEY: base64Key(),
          API_KEY_PEPPER: base64Key(),
        },
      },
    ],
  });
  const { url } = await server.listen();
  const worker = server.getWorker<Env>();
  await worker.applyD1Migrations("DB");
  const env = await worker.getEnv();
  const db = dbFor(env.DB);

  const served = { installed: true, exposed: true, updatedAt: Date.now() };
  await db.insert(models).values([
    { ...served, name: MODEL },
    { ...served, name: OTHER_MODEL },
  ]);
  await db.insert(modelAliases).values({ alias: ALIAS, modelName: MODEL, updatedAt: Date.now() });

  let apps = 0;
  /** A new application with one key, made by the app's own services. `now` is the creation time. */
  const createKey = async (settings: Partial<ApiKeySettings> = {}, now = Date.now()) => {
    const deps = { ids: uuidV7IdGen, clock: { now: () => now }, crypto: webCrypto };
    const app = await appService(env, deps).create(`contract ${String(++apps)}`, null, "");
    return keyService(env, deps).create(
      app.id,
      {
        name: "contract",
        allowedModels: null,
        rpmLimit: 1000,
        monthlyTokenQuota: null,
        expiresAt: null,
        ...settings,
      },
      "",
    );
  };
  /** The owner, signed in: the headers of a call from the dashboard. Call it once. */
  const signIn = async (): Promise<Record<string, string>> => {
    const now = Date.now();
    const deps = { ids: uuidV7IdGen, clock: { now: () => now }, crypto: webCrypto };
    const userId = uuidV7IdGen.newId();
    await new AdminRepository(db).create({ id: userId, username: "owner", passwordHash: "x", now });
    const { token } = await sessionService(env, deps).create({
      userId,
      mfaPassed: true,
      ip: "127.0.0.1",
      userAgent: undefined,
    });
    return {
      Cookie: `__Host-session=${token}`,
      Origin: url.origin,
      "Content-Type": "application/json",
    };
  };
  const revokeKey = (id: string) =>
    keyService(env, {
      ids: uuidV7IdGen,
      clock: { now: () => Date.now() },
      crypto: webCrypto,
    }).revoke(id, "");

  return { url, nodeToken, db, createKey, revokeKey, signIn, close: () => server.close() };
}
