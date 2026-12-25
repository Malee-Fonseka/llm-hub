import { describe, expect, it } from "vitest";
import { nextAlarmAt, splitDue, withDeadline, withoutDeadline } from "../src/hub/deadlines.js";
import { isOnline, type PresenceInput } from "../src/hub/presence.js";

describe("deadlines", () => {
  it("adds, replaces and removes a deadline without changing the input", () => {
    const empty = {};
    const one = withDeadline(empty, "hello", 100);
    expect(empty).toEqual({});
    expect(one).toEqual({ hello: 100 });
    expect(withDeadline(one, "hello", 200)).toEqual({ hello: 200 });
    expect(withoutDeadline(one, "hello")).toEqual({});
    expect(one).toEqual({ hello: 100 });
  });

  it("splits due from pending deadlines", () => {
    expect(splitDue({ hello: 100 }, 99)).toEqual({ due: [], rest: { hello: 100 } });
    expect(splitDue({ hello: 100 }, 100)).toEqual({ due: ["hello"], rest: {} });
    expect(splitDue({}, 1)).toEqual({ due: [], rest: {} });
    const fromAnotherVersion = { hello: 200, unknown: 1, later: 300 };
    expect(splitDue(fromAnotherVersion, 100)).toEqual({ due: [], rest: { hello: 200 } });
    expect(splitDue({ hello: 90, opCleanup: 50 }, 100).due).toEqual(["opCleanup", "hello"]);
    expect(splitDue({ hello: 90, opCleanup: 200 }, 100)).toEqual({
      due: ["hello"],
      rest: { opCleanup: 200 },
    });
  });

  it("picks the earliest deadline for the alarm", () => {
    expect(nextAlarmAt({})).toBeUndefined();
    expect(nextAlarmAt({ hello: 42 })).toBe(42);
    expect(nextAlarmAt({ hello: 42, opCleanup: 7 })).toBe(7);
  });
});

describe("presence", () => {
  const base: PresenceInput = {
    socketOpen: true,
    helloAt: 1_000,
    connectedAt: 1_000,
    lastPongAt: null,
    now: 2_000,
  };

  it.each<[string, Partial<PresenceInput>, boolean]>([
    ["right after hello, before any ping", {}, true],
    ["no socket", { socketOpen: false }, false],
    ["before hello", { helloAt: null }, false],
    ["recent pong", { lastPongAt: 50_000, now: 100_000 }, true],
    ["pong 59.9 s ago", { lastPongAt: 40_100, now: 100_000 }, true],
    ["pong exactly 60 s ago", { lastPongAt: 40_000, now: 100_000 }, false],
    ["no ping for 60 s after connect", { now: 61_000 }, false],
  ])("%s → %s", (_label, change, expected) => {
    expect(isOnline({ ...base, ...change })).toBe(expected);
  });
});
