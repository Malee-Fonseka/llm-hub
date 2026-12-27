import { describe, expect, it } from "vitest";
import {
  dayPoints,
  lastDays,
  memoryText,
  NONE,
  pauseProgress,
  queueText,
  todayTiles,
  unloadText,
} from "@/lib/dashboard";
import type { UsageBucket } from "@/lib/dashboard-api";
import { BUCKET, NODE } from "./dashboard-data";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("lastDays", () => {
  // 20 December, 20:00 UTC: already the 21st in India, still the 20th in New York.
  const now = Date.UTC(2026, 11, 20, 20);

  it.each([
    ["UTC", 0, Date.UTC(2026, 11, 20)],
    ["India", 330, Date.UTC(2026, 11, 21) - 5.5 * HOUR],
    ["New York", -300, Date.UTC(2026, 11, 20) + 5 * HOUR],
  ])("starts today at midnight in %s", (_name, utcOffset, midnight) => {
    expect(lastDays(1, now, utcOffset)).toEqual({ from: midnight, to: midnight + DAY, utcOffset });
  });

  it("includes today in a longer period, within the API's 90 days", () => {
    const { from, to } = lastDays(90, now, 330);
    expect(to - from).toBe(90 * DAY);
    expect(to).toBeGreaterThan(now);
  });
});

describe("todayTiles", () => {
  const tiles = (values: Partial<UsageBucket>) =>
    Object.fromEntries(
      todayTiles({ ...BUCKET, ...values }).map(({ label, value, hint }) => [label, [value, hint]]),
    );

  it("works out today's numbers", () => {
    expect(
      tiles({
        requests: 8,
        errors: 1,
        cancelled: 2,
        promptTokens: 400,
        completionTokens: 250,
        coldStarts: 1,
        avgTokensPerSec: 41.26,
      }),
    ).toEqual({
      Requests: ["8", "2 cancelled"],
      Tokens: ["650", "400 in, 250 out"],
      "Error rate": ["13%", "1 failed"],
      Speed: ["41.3 tok/s", "Average without 1 cold start"],
    });
  });

  it("shows a day without requests as no value, not as 0%", () => {
    expect(tiles({})).toMatchObject({
      Requests: ["0", "None cancelled"],
      "Error rate": [NONE, "0 failed"],
      Speed: [NONE, "Average"],
    });
  });

  it("does not round one failure among many down to 0%", () => {
    expect(tiles({ requests: 5000, errors: 1 })["Error rate"]).toEqual(["<0.1%", "1 failed"]);
    expect(tiles({ requests: 200, errors: 1 })["Error rate"]?.[0]).toBe("0.5%");
    expect(tiles({ requests: 200 })["Error rate"]?.[0]).toBe("0%");
  });
});

describe("the PC's texts", () => {
  it("says what a paused PC is still doing", () => {
    const paused = { ...NODE, paused: true, unloadPending: true };
    expect(pauseProgress({ ...paused, queue: { inFlight: 1, waiting: 0 } })).toContain(
      "Finishing 1 request,",
    );
    expect(pauseProgress(paused)).toBe("Freeing the GPU memory.");
    expect(pauseProgress({ ...paused, online: false })).toContain("connected again");
    expect(pauseProgress({ ...paused, unloadPending: false })).toContain("until you resume");
  });

  it("says when a model is unloaded", () => {
    const at = (left: number) => unloadText(1000 + left, 1000);
    expect(at(4 * MINUTE)).toBe("unloads in 4 min");
    expect(at(5 * HOUR)).toBe("unloads in 5 h");
    expect(at(-5)).toBe("unloads in under a minute");
    expect(at(300 * 365 * DAY)).toBe("kept loaded");
    expect(unloadText(undefined, 1000)).toBeNull();
  });

  it("copes with missing readings", () => {
    expect(memoryText(undefined, 4096)).toBe(NONE);
    expect(memoryText(2048)).toBe("2.0 GB");
    expect(memoryText(0, 4096)).toBe("0.0 GB of 4.0 GB");
  });

  it("says what the queue does, and how many can run when it is more than one", () => {
    const idle = { inFlight: 0, waiting: 0 };
    const busy = { inFlight: 1, waiting: 2 };
    for (const nodeInfo of [null, {}, { maxConcurrency: 1 }]) {
      expect(queueText({ queue: idle, nodeInfo })).toBe("Idle");
      expect(queueText({ queue: busy, nodeInfo })).toBe("1 running, 2 waiting");
    }
    const nodeInfo = { maxConcurrency: 2 };
    expect(queueText({ queue: idle, nodeInfo })).toBe("Idle, up to 2 at once");
    expect(queueText({ queue: busy, nodeInfo })).toBe("1 of 2 running, 2 waiting");
  });
});

describe("chart points", () => {
  it("splits a day's requests so that the parts add up", () => {
    const day = { ...BUCKET, key: "2026-12-20", requests: 10, errors: 2, cancelled: 3 };
    expect(dayPoints([day])).toEqual([{ day: "2026-12-20", answered: 5, failed: 2, cancelled: 3 }]);
  });
});
