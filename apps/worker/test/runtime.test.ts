import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";

describe("scheduled handler", () => {
  it("runs the daily cron without throwing", async () => {
    const controller = createScheduledController({ cron: "0 3 * * *", scheduledTime: Date.now() });
    const ctx = createExecutionContext();
    await worker.scheduled(controller, env, ctx);
    await waitOnExecutionContext(ctx);
  });
});

describe("NodeHub binding", () => {
  it("reaches the Durable Object, which answers GET /state", async () => {
    const stub = env.NODE_HUB.get(env.NODE_HUB.idFromName("primary"));
    const res = await stub.fetch("https://hub/state");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ queue: { inFlight: 0, waiting: 0 } });
  });
});

describe("D1 binding", () => {
  it("answers a query on the local database", async () => {
    const row = await env.DB.prepare("SELECT 1 AS one").first<{ one: number }>();
    expect(row).toStrictEqual({ one: 1 });
  });
});
