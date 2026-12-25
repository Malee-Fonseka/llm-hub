import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { Clock, IdGen } from "../src/services/ports.js";

/** These tests never reach the hub. */
const unusedHub = (): never => {
  throw new Error("hub not expected");
};

// Fixed ports: the id and the latency in the log line are predictable.
const ids: IdGen = { newId: () => "0193b7f2-0000-7000-8000-000000000001" };
function steppingClock(stepMs: number): Clock {
  let now = 1_765_584_000_000;
  return {
    now: () => {
      const current = now;
      now += stepMs;
      return current;
    },
  };
}

function captureLogLines() {
  const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  return () => spy.mock.calls.map((args) => JSON.parse(String(args[0])) as Record<string, unknown>);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("access log line (SECURITY §11)", () => {
  it("records id, method, route pattern, status and latency", async () => {
    const lines = captureLogLines();
    const res = await createApp({ ids, clock: steppingClock(7), hub: unusedHub }).request(
      "/health",
      {},
      env,
    );

    expect(res.headers.get("x-request-id")).toBe("0193b7f2-0000-7000-8000-000000000001");
    expect(lines()).toContainEqual({
      level: "info",
      msg: "request",
      requestId: "0193b7f2-0000-7000-8000-000000000001",
      method: "GET",
      route: "/health",
      status: 200,
      latencyMs: 7,
    });
  });

  it("never logs the query string or path parameters of the URL", async () => {
    const lines = captureLogLines();
    await createApp({ ids, clock: steppingClock(1), hub: unusedHub }).request(
      "/api/unknown/secret-value?token=abc",
      {},
      env,
    );

    const text = JSON.stringify(lines());
    expect(text).not.toContain("secret-value");
    expect(text).not.toContain("token=abc");
  });
});
