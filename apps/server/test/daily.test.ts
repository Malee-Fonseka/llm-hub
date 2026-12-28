import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AFTER_START_MS, Daily, nextRunAt } from "../src/daily.js";
import { logged } from "./log-guard.js";

const at = (text: string) => Date.parse(`2027-01-${text}Z`);
const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: at("10T12:00:00") });
});
afterEach(() => {
  vi.useRealTimers();
});

it("knows the next night", () => {
  expect(nextRunAt(at("10T02:59:59.999"))).toBe(at("10T03:00:00"));
  expect(nextRunAt(at("10T03:00:00"))).toBe(at("11T03:00:00"));
  expect(nextRunAt(at("31T12:00:00"))).toBe(Date.parse("2027-02-01T03:00:00Z"));
});

it("works shortly after the start, and every night, also after an error", async () => {
  const times: string[] = [];
  const daily = new Daily(() => {
    times.push(new Date().toISOString().slice(8, 16));
    return Promise.reject(new Error("disk full"));
  });
  await vi.advanceTimersByTimeAsync(AFTER_START_MS - 1);
  expect(times).toEqual([]);
  await vi.advanceTimersByTimeAsync(48 * HOUR);
  expect(times).toEqual(["10T12:01", "11T03:00", "12T03:00"]);
  expect(logged("cleanup.failed")).toHaveLength(3);
  await daily.stop();
  await vi.advanceTimersByTimeAsync(48 * HOUR);
  expect(times).toHaveLength(3);
});

it("is at most an hour late when the machine slept", async () => {
  const work = vi.fn(() => Promise.resolve());
  const daily = new Daily(work);
  await vi.advanceTimersByTimeAsync(AFTER_START_MS);
  vi.setSystemTime(at("11T08:00:00")); // timers have not seen this time go by
  await vi.advanceTimersByTimeAsync(HOUR);
  expect(work).toHaveBeenCalledTimes(2);
  await daily.stop();
});

it("lets a run end before it stops, and starts none after it", async () => {
  let end = () => undefined as unknown;
  const work = vi.fn(() => new Promise<void>((resolve) => (end = resolve)));
  const daily = new Daily(work);
  await vi.advanceTimersByTimeAsync(AFTER_START_MS);
  let stopped = false;
  const stopping = daily.stop().then(() => (stopped = true));
  await vi.advanceTimersByTimeAsync(10);
  expect(stopped).toBe(false);
  end();
  await stopping;
  await vi.advanceTimersByTimeAsync(48 * HOUR);
  expect(work).toHaveBeenCalledOnce();
});
