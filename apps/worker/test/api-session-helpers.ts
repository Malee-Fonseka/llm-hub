import { env } from "cloudflare:workers";
import { systemClock } from "../src/adapters/clock.js";
import { webCrypto } from "../src/adapters/crypto.js";
import { uuidV7IdGen } from "../src/adapters/id.js";
import { sessionService } from "../src/composition.js";
import { AdminRepository } from "../src/repositories/admin.js";
import { db } from "./db-helpers.js";

// Sessions straight from the service, for tests about access rather than login.

export const API_BASE = "https://llm-hub.test";
export const ADMIN_ID = "0193b7f2-6c1e-7a3b-8c4d-0000000000aa";

export async function addAdmin(): Promise<void> {
  await new AdminRepository(db()).create({
    id: ADMIN_ID,
    username: "owner",
    passwordHash:
      "pbkdf2-sha256$15000$ncsuOoPoUl4xApCZnAAHbQ$QsB6j6zAWnzvgiS9QENIyjqN0nu6UOV6NZc8C7qznyE",
    now: Date.now(),
  });
}

export async function newSession(mfaPassed: boolean): Promise<string> {
  const sessions = sessionService(env, { ids: uuidV7IdGen, clock: systemClock, crypto: webCrypto });
  const { token } = await sessions.create({
    userId: ADMIN_ID,
    mfaPassed,
    ip: "203.0.113.9",
    userAgent: undefined,
  });
  return token;
}

export function apiHeaders(
  token?: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Origin: API_BASE,
    "Content-Type": "application/json",
    "CF-Connecting-IP": "203.0.113.9",
    ...(token === undefined ? {} : { Cookie: `__Host-session=${token}` }),
    ...extra,
  };
}
