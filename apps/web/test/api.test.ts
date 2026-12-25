import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, authApi, authErrorMessage } from "@/lib/api";
import { apiError, fakeApi, json } from "./fake-api";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function errorOf(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ApiError)) throw new Error("expected an ApiError");
  return error;
}

describe("apiFetch", () => {
  it("sends JSON with the content type on mutating calls, even without a body", async () => {
    const api = fakeApi({
      "POST /api/auth/login": () => json({ mfaRequired: true, enrollmentRequired: false }),
      "POST /api/auth/logout": () => new Response(null, { status: 204 }),
      "GET /api/auth/me": () => json({ username: "o", mfaPassed: true, totpEnabled: true }),
    });
    await authApi.login("owner", "pw");
    await authApi.logout();
    await authApi.me();
    const [login, logout, me] = api.calls;
    expect(login?.headers.get("content-type")).toBe("application/json");
    expect(login?.body).toEqual({ username: "owner", password: "pw" });
    expect(logout?.headers.get("content-type")).toBe("application/json");
    expect(logout?.body).toBeUndefined();
    expect(me?.headers.get("content-type")).toBeNull();
  });

  it("turns the /api error shape into ApiError, with Retry-After", async () => {
    fakeApi({
      "POST /api/auth/login": () => apiError(429, "locked_out", { "Retry-After": "600" }),
    });
    const error = await errorOf(authApi.login("a", "b"));
    expect(error).toMatchObject({ status: 429, code: "locked_out", retryAfterSec: 600 });
    expect(authErrorMessage(error)).toBe("Too many failed attempts. Try again in 10 min.");
  });

  it("reports unexpected bodies and network failures as ApiError", async () => {
    fakeApi({
      "GET /a": () => new Response("<html>", { status: 502 }),
      "GET /b": () => json({ wrong: true }),
    });
    expect(await errorOf(apiFetch("GET", "/a"))).toMatchObject({ status: 502, code: "internal" });
    expect(await errorOf(authApi.me())).toMatchObject({ code: "not_found" });
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await errorOf(authApi.login("a", "b"))).toMatchObject({ status: 0, code: "network" });
  });

  it("treats 401 on me as logged out", async () => {
    fakeApi({ "GET /api/auth/me": () => apiError(401, "unauthenticated") });
    expect(await authApi.me()).toBeNull();
  });

  it("maps error codes to short messages", () => {
    expect(authErrorMessage(new ApiError(401, "invalid_credentials", "x"))).toMatch(
      /did not match/,
    );
    expect(authErrorMessage(new ApiError(429, "locked_out", "x"))).toMatch(/15 min/);
    const day = new ApiError(429, "locked_out", "x", 86_000);
    expect(authErrorMessage(day)).toBe("Too many failed attempts. Try again in 24 h.");
    expect(authErrorMessage(new Error("boom"))).toBe("Something went wrong. Try again.");
  });
});
