import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { isJsonContentType } from "../src/middleware/csrf.js";
import { addAdmin, API_BASE, apiHeaders, newSession } from "./api-session-helpers.js";
import { resetAuthTables } from "./db-helpers.js";

const app = createApp();
const LOGIN = `${API_BASE}/api/auth/login`;
const loginBody = JSON.stringify({ username: "owner", password: "whatever-long-enough" });

function post(url: string, headers: Record<string, string>, body = loginBody) {
  return app.request(url, { method: "POST", headers, body }, env);
}

async function expectRefused(res: Response) {
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({
    error: { code: "forbidden", message: "Cross-origin request refused" },
  });
}

const without = (key: string) => {
  const headers = apiHeaders();
  return Object.fromEntries(Object.entries(headers).filter(([k]) => k !== key));
};

beforeEach(async () => {
  await resetAuthTables();
  await addAdmin();
});

describe("CSRF", () => {
  it("refuses a wrong, foreign-scheme, null or missing Origin", async () => {
    for (const origin of [
      "https://evil.example",
      "http://llm-hub.test",
      "null",
      "https://llm-hub.test.evil.example",
    ]) {
      await expectRefused(await post(LOGIN, apiHeaders(undefined, { Origin: origin })));
    }
    await expectRefused(await post(LOGIN, without("Origin")));
  });

  it("refuses anything but JSON", async () => {
    for (const type of [
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=x",
      "text/plain",
      "application/jsonx",
    ]) {
      await expectRefused(await post(LOGIN, apiHeaders(undefined, { "Content-Type": type })));
    }
    await expectRefused(await post(LOGIN, without("Content-Type")));
  });

  it("refuses before any D1 work: no attempt recorded, the session survives", async () => {
    const token = await newSession(true);
    await expectRefused(
      await post(
        `${API_BASE}/api/auth/logout`,
        apiHeaders(token, { Origin: "https://evil.example" }),
        "",
      ),
    );
    await expectRefused(await post(LOGIN, apiHeaders(undefined, { "Content-Type": "text/plain" })));
    const attempts = await env.DB.prepare("SELECT count(*) AS n FROM login_attempts").first<{
      n: number;
    }>();
    expect(attempts?.n).toBe(0);
    const me = await app.request(`${API_BASE}/api/auth/me`, { headers: apiHeaders(token) }, env);
    expect(me.status).toBe(200);
  });

  it("accepts same-origin JSON (with a charset) and GET without Origin", async () => {
    const res = await post(
      LOGIN,
      apiHeaders(undefined, { "Content-Type": "Application/JSON; charset=utf-8" }),
    );
    expect(res.status).toBe(401); // reached the service: wrong password
    const token = await newSession(true);
    const me = await app.request(
      `${API_BASE}/api/auth/me`,
      { headers: { Cookie: `__Host-session=${token}` } },
      env,
    );
    expect(me.status).toBe(200);
    expect(me.headers.get("cache-control")).toBe("no-store");
  });

  it("sends no CORS headers on /api, preflight included", async () => {
    const responses = [
      await post(LOGIN, apiHeaders(undefined, { Origin: "https://evil.example" })),
      await app.request(
        LOGIN,
        {
          method: "OPTIONS",
          headers: {
            Origin: "https://evil.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
          },
        },
        env,
      ),
      await post(LOGIN, apiHeaders()),
    ];
    for (const res of responses) {
      expect([...res.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
    }
  });

  it("parses the media type", () => {
    expect(isJsonContentType("application/json")).toBe(true);
    expect(isJsonContentType(" APPLICATION/JSON ;charset=UTF-8")).toBe(true);
    expect(isJsonContentType("application/json-patch+json")).toBe(false);
    expect(isJsonContentType(undefined)).toBe(false);
    expect(isJsonContentType("")).toBe(false);
  });
});
