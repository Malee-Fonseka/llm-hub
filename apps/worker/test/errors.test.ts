import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AppError } from "../src/errors.js";
import { openAiErrorType } from "../src/openai/errors.js";
import { callV1, newApiKey } from "./api-key-helpers.js";
import { addAdmin, newSession } from "./api-session-helpers.js";
import { resetAuthTables, resetServingTables } from "./db-helpers.js";

// /api routes need a full session and /v1 routes an API key; these tests are about the error shape.
let session: RequestInit = {};
let key: string;
beforeEach(async () => {
  await resetAuthTables();
  await resetServingTables();
  await addAdmin();
  session = { headers: { Cookie: `__Host-session=${await newSession(true)}` } };
  ({ key } = await newApiKey());
});

// A fresh app with test-only routes that throw; `app.request` runs it with the real bindings.
function appWithThrowingRoutes() {
  const app = createApp();
  const conflict = () =>
    new AppError({
      code: "conflict",
      httpStatus: 409,
      message: "Alias points to this model",
      details: { alias: "chat-default" },
    });
  const rateLimited = () =>
    new AppError({
      code: "rate_limited",
      httpStatus: 429,
      message: "Too many requests",
      retryable: true,
      param: "model",
    });
  app.get("/api/test/app-error", () => {
    throw conflict();
  });
  app.get("/v1/test/app-error", () => {
    throw rateLimited();
  });
  app.get("/api/test/crash", () => {
    throw new Error("secret-ish internal detail");
  });
  app.get("/v1/test/crash", () => {
    throw new Error("secret-ish internal detail");
  });
  return app;
}

describe("error middleware", () => {
  const app = appWithThrowingRoutes();

  it("maps AppError to the /api shape with details", async () => {
    const res = await app.request("/api/test/app-error", session, env);
    expect(res.status).toBe(409);
    expect(await res.json()).toStrictEqual({
      error: {
        code: "conflict",
        message: "Alias points to this model",
        details: { alias: "chat-default" },
      },
    });
  });

  it("maps AppError to the OpenAI shape on /v1, with param", async () => {
    const res = await callV1(app, "/v1/test/app-error", key);
    expect(res.status).toBe(429);
    expect(await res.json()).toStrictEqual({
      error: {
        message: "Too many requests",
        type: "rate_limit_error",
        param: "model",
        code: "rate_limited",
      },
    });
  });

  it.each(["/api/test/crash", "/v1/test/crash"])(
    "turns an unknown error on %s into 500 internal without leaking its message",
    async (path) => {
      const res = path.startsWith("/api")
        ? await app.request(path, session, env)
        : await callV1(app, path, key);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain("secret-ish");
      expect(text).toContain('"code":"internal"');
    },
  );

  it("keeps security headers and the request id on error responses", async () => {
    const res = await app.request("/api/test/crash", session, env);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-request-id")).not.toBeNull();
  });
});

describe("openAiErrorType", () => {
  it.each([
    [400, "invalid_request_error"],
    [401, "authentication_error"],
    [403, "permission_error"],
    [404, "invalid_request_error"],
    [413, "invalid_request_error"],
    [429, "rate_limit_error"],
    [500, "server_error"],
    [502, "server_error"],
    [503, "server_error"],
    [504, "server_error"],
  ] as const)("maps %i to %s", (status, type) => {
    expect(openAiErrorType(status)).toBe(type);
  });
});
