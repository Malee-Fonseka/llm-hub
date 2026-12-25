import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { API_ACCESS, accessLevel } from "../src/middleware/session-auth.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { resetAuthTables } from "./db-helpers.js";

// SECURITY §14 item 1: every /api route needs a full session unless API.md lists it. Adding an
// exception means changing EXPECTED here on purpose.
const EXPECTED: Record<string, "public" | "mfaPending"> = {
  "POST /api/auth/login": "public",
  "POST /api/auth/logout": "public",
  "POST /api/auth/totp/verify": "mfaPending",
  "POST /api/auth/totp/enroll": "mfaPending",
  "POST /api/auth/totp/enroll/confirm": "mfaPending",
  "GET /api/auth/me": "mfaPending",
};

const app = createApp();

/** Every registered /api route as `METHOD /path` (middleware entries are method ALL). */
function apiRoutes(): { method: string; path: string }[] {
  const seen = new Set<string>();
  return app.routes
    .filter((r) => r.method !== "ALL" && (r.path === "/api" || r.path.startsWith("/api/")))
    .filter((r) => {
      const key = `${r.method} ${r.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((r) => ({ method: r.method, path: r.path }));
}

async function call(method: string, path: string, token?: string) {
  const res = await app.request(
    `${API_BASE}${path.replace(/:\w+/g, "x")}`,
    { method, headers: apiHeaders(token), ...(method === "GET" ? {} : { body: "{}" }) },
    env,
  );
  const code =
    res.status === 401 ? (await res.json<{ error: { code: string } }>()).error.code : undefined;
  return { status: res.status, code };
}

beforeEach(async () => {
  await resetAuthTables();
  await addAdmin();
});

describe("/api access levels", () => {
  it("declares exactly the exceptions API.md lists", () => {
    expect(API_ACCESS).toEqual(EXPECTED);
    const registered = new Set(apiRoutes().map((r) => `${r.method} ${r.path}`));
    for (const key of Object.keys(API_ACCESS)) expect(registered).toContain(key);
  });

  it("defaults to full, also for HEAD and unknown routes", () => {
    expect(accessLevel("POST", "/api/apps")).toBe("full");
    expect(accessLevel("HEAD", "/api/auth/me")).toBe("mfaPending");
    expect(accessLevel("GET", "/api/auth/login")).toBe("full");
    expect(accessLevel("POST", "/api/auth/me")).toBe("full");
  });

  it("protects every registered /api route by its level", async () => {
    const routes = apiRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(8);
    for (const { method, path } of routes) {
      const level = EXPECTED[`${method} ${path}`] ?? "full";
      const label = `${method} ${path}`;

      const anonymous = await call(method, path);
      if (level === "public") expect(anonymous.code, label).toBeUndefined();
      else expect(anonymous, label).toEqual({ status: 401, code: "unauthenticated" });

      // A fresh session per call: some routes delete sessions.
      const pending = await call(method, path, await newSession(false));
      if (level === "full") expect(pending, label).toEqual({ status: 401, code: "mfa_required" });
      else expect(pending.code, label).toBeUndefined();

      const full = await call(method, path, await newSession(true));
      expect(full.code, label).toBeUndefined();
    }
  });

  it("hides unknown /api paths from visitors without a session", async () => {
    expect(await call("GET", "/api/nope")).toEqual({ status: 401, code: "unauthenticated" });
    expect((await call("GET", "/api/nope", await newSession(false))).code).toBe("mfa_required");
    const full = await newSession(true);
    expect((await call("GET", "/api/nope", full)).status).toBe(404);
    // Removed in version 2 (ADR-020).
    expect((await call("POST", "/api/playground/chat", full)).status).toBe(404);
    expect((await call("GET", "/api/node/metrics?from=0&to=1", full)).status).toBe(404);
    expect((await call("POST", "/api/apps/a1/archive", full)).status).toBe(404);
  });

  it("leaves a dead cookie alone: the browser may have a newer one by now", async () => {
    const res = await app.request(
      `${API_BASE}/api/auth/me`,
      { headers: apiHeaders("A".repeat(43)) },
      env,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
