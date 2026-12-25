import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from "../src/lib/security-headers.js";
import { newApiKey } from "./api-key-helpers.js";
import { UUID_V7, call } from "./helpers.js";

describe("GET /health", () => {
  it("returns 200 with exactly { status: ok }", async () => {
    const res = await call("/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toStrictEqual({ status: "ok" });
  });
});

describe("x-request-id", () => {
  it("is a UUIDv7 and new on every request", async () => {
    const first = (await call("/health")).headers.get("x-request-id");
    const second = (await call("/health")).headers.get("x-request-id");
    expect(first).toMatch(UUID_V7);
    expect(second).toMatch(UUID_V7);
    expect(first).not.toBe(second);
  });

  it("ignores an id sent by the client", async () => {
    const res = await call("/health", { headers: { "x-request-id": "client-chosen" } });
    expect(res.headers.get("x-request-id")).toMatch(UUID_V7);
  });

  it("is present on error responses", async () => {
    const res = await call("/api/does-not-exist");
    expect(res.headers.get("x-request-id")).toMatch(UUID_V7);
  });
});

describe("security headers (SECURITY §8)", () => {
  it("uses the exact CSP from SECURITY.md", () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; " +
        "base-uri 'none'; form-action 'self'; object-src 'none'",
    );
  });

  it.each(["/health", "/api/does-not-exist", "/v1/does-not-exist"])(
    "are all set on %s",
    async (path) => {
      const res = await call(path);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        expect(res.headers.get(name), name).toBe(value);
      }
    },
  );

  it.each(["/api/does-not-exist", "/v1/does-not-exist", "/api", "/v1"])(
    "include Cache-Control: no-store on %s",
    async (path) => {
      expect((await call(path)).headers.get("cache-control")).toBe("no-store");
    },
  );

  it("do not force no-store outside /api and /v1", async () => {
    expect((await call("/health")).headers.get("cache-control")).toBeNull();
  });
});

describe("unknown routes", () => {
  it("include the removed /dev/chat, whatever token comes along (task 3.8)", async () => {
    const token = "x".repeat(40);
    const res = await createApp().request(
      "https://llm-hub.test/dev/chat",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "qwen3:1.7b", messages: [{ role: "user", content: "Hi" }] }),
      },
      { ...env, DEV_TOKEN: token }, // the secret may still be set on the Worker
    );
    expect(res.status).toBe(404);
  });

  it("answer /api paths without a session with 401 in the /api error shape", async () => {
    // With a full session the answer is 404 (test/api-access.test.ts).
    const res = await call("/api/does-not-exist");
    expect(res.status).toBe(401);
    expect(await res.json()).toStrictEqual({
      error: { code: "unauthenticated", message: "Not logged in" },
    });
  });

  it("answer /v1 paths without an API key with 401 in the OpenAI error shape", async () => {
    const res = await call("/v1/does-not-exist", { method: "POST" });
    expect(res.status).toBe(401);
    expect(await res.json()).toStrictEqual({
      error: {
        message: "Invalid API key",
        type: "authentication_error",
        param: null,
        code: "invalid_api_key",
      },
    });
  });

  it("answer /v1 paths with a valid key with 404 in the OpenAI error shape", async () => {
    const { key } = await newApiKey();
    const res = await call("/v1/does-not-exist", { headers: { Authorization: `Bearer ${key}` } });
    expect(res.status).toBe(404);
    expect(await res.json()).toStrictEqual({
      error: {
        message: "Not found",
        type: "invalid_request_error",
        param: null,
        code: "not_found",
      },
    });
  });
});
