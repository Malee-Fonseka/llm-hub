import { webCrypto } from "../src/adapters/crypto.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { appService, keyService, sessionService } from "../src/composition.js";
import { dbFor } from "../src/db/client.js";
import { modelAliases, models } from "../src/db/schema.js";
import { AdminRepository } from "../src/repositories/admin.js";
import type { ApiKeySettings } from "../src/services/ports.js";
import type { Settings } from "../src/settings.js";

// A running llm-hub, seen from outside. The same tests run on both paths (ADR-017): a setup file says how llm-hub
// starts, `on-cloudflare.ts` here and `apps/server/test/contract/on-container.ts` there.

export const MODEL = "qwen3:1.7b";
export const OTHER_MODEL = "gemma3:1b";
export const ALIAS = "chat-default";

/** An installation of its own, with new secrets and an empty database. */
export interface Installation {
  /** Where the tests reach it. */
  readonly url: URL;
  /** The site as a browser names it. */
  readonly origin: string;
  /** Its secrets and its database. */
  readonly env: Settings;
  /** The headers of a request that comes from this address. */
  readonly from: (ip: string) => Record<string, string>;
  readonly close: () => Promise<void>;
  /** Only the container: ends the program without a warning and starts it again. */
  readonly crash?: () => Promise<void>;
}

let start: (() => Promise<Installation>) | undefined;
/** For the setup file. */
export const startWith = (platform: typeof start): void => {
  start = platform;
};

export async function startHub() {
  if (start === undefined) throw new Error("no setup file says how llm-hub starts");
  const installation = await start();
  const { env, origin } = installation;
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
      Origin: origin,
      "Content-Type": "application/json",
    };
  };
  const revokeKey = (id: string) =>
    keyService(env, {
      ids: uuidV7IdGen,
      clock: { now: () => Date.now() },
      crypto: webCrypto,
    }).revoke(id, "");

  return { ...installation, nodeToken: env.NODE_TOKEN, db, createKey, revokeKey, signIn };
}
