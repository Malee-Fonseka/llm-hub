import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { webCrypto } from "../src/adapters/crypto.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import type { createApp } from "../src/app.js";
import { appService, keyService, type CoreDeps } from "../src/composition.js";
import type { KeyView } from "../src/services/keys.js";
import type { ApiKeySettings } from "../src/services/ports.js";

// Real API keys from the services, for tests of `/v1`.

const IP = "203.0.113.9";
let apps = 0;

export interface TestKey extends KeyView {
  readonly key: string;
}

/** A new application with one key. */
export async function newApiKey(
  settings: Partial<ApiKeySettings> = {},
  now: () => number = Date.now,
): Promise<TestKey> {
  const deps: CoreDeps = { ids: uuidV7IdGen, clock: { now }, crypto: webCrypto };
  const app = await appService(env, deps).create(`test app ${String(++apps)}`, null, IP);
  return keyService(env, deps).create(
    app.id,
    {
      name: "test key",
      allowedModels: null,
      rpmLimit: 20,
      monthlyTokenQuota: null,
      expiresAt: null,
      ...settings,
    },
    IP,
  );
}

/** Calls the app and waits for its `waitUntil` work, as the runtime would. */
export async function callV1(
  app: ReturnType<typeof createApp>,
  path: string,
  key?: string,
  init: RequestInit = {},
  bindings: Env = env,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (key !== undefined) headers.set("Authorization", `Bearer ${key}`);
  const ctx = createExecutionContext();
  const url = `https://llm-hub.test${path}`;
  const res = await app.request(url, { ...init, headers }, bindings, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
