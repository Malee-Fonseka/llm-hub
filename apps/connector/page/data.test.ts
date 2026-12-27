import { describe, expect, it } from "vitest";
import type { Charts } from "../src/history/charts.js";
import { ModelColors, OTHER, runs, ticks, tokenBars } from "./data.js";
import { errorText, formatSeconds, unloadText } from "./text.js";

const tokens = (at: number, model: string, promptTokens: number, completionTokens = 0) => ({
  at,
  model,
  requests: 1,
  promptTokens,
  completionTokens,
});
const charts = (list: Charts["tokens"]): Charts => ({
  from: 100,
  to: 400,
  stepMs: 100,
  gpuStepMs: 100,
  tokens: list,
  firstToken: [],
  gpu: [],
});

describe("tokenBars", () => {
  it("has a step for every part of the period, also without tokens", () => {
    const { series, steps, max } = tokenBars(
      charts([tokens(100, "a", 5, 7), tokens(300, "a", 1), tokens(300, "b", 2)]),
      new ModelColors(),
    );
    expect(series.map(({ name }) => name)).toEqual(["a", "b"]);
    expect(steps).toEqual([
      { at: 100, parts: [12, 0] },
      { at: 200, parts: [0, 0] },
      { at: 300, parts: [1, 2] },
    ]);
    expect(max).toBe(12);
  });

  it("adds up everything after the third model, and loses no token", () => {
    const list = ["a", "b", "c", "d", "e"].map((model, i) => tokens(200, model, 50 - i * 10));
    const { series, steps } = tokenBars(charts(list), new ModelColors());
    expect(series.map(({ name }) => name)).toEqual(["a", "b", "c", OTHER.name]);
    expect(steps[1]?.parts).toEqual([50, 40, 30, 30]);
  });

  it("a model called like the rest stays a model", () => {
    const list = [OTHER.name, "b", "c", "d"].map((model, i) => tokens(200, model, 50 - i * 10));
    expect(tokenBars(charts(list), new ModelColors()).steps[1]?.parts).toEqual([50, 40, 30, 20]);
  });

  it("nothing at all", () => {
    expect(tokenBars(charts([]), new ModelColors())).toMatchObject({ series: [], max: 0 });
  });
});

it("a model keeps its colour when others come and go", () => {
  const colors = new ModelColors();
  const [a, b] = colors.assign(["a", "b"]);
  expect(a?.color).not.toBe(b?.color);
  expect(colors.assign(["b", "a", "c"]).find(({ name }) => name === "b")).toEqual(b);
  expect(colors.assign(["d", "b"]).find(({ name }) => name === "b")).toEqual(b);
  const all = colors.assign(["x", "y", "b"]);
  expect(all).toContainEqual(b);
  expect(new Set(all.map(({ color }) => color)).size).toBe(3);
});

describe("ticks", () => {
  it.each([
    [0, [0]],
    [1, [0, 1]],
    [3, [0, 1, 2, 3]],
    [100, [0, 25, 50, 75, 100]],
    [4_100, [0, 2_000, 4_000, 6_000]],
    [98_000, [0, 25_000, 50_000, 75_000, 100_000]],
  ])("up to %i", (max, expected) => {
    expect(ticks(max)).toEqual(expected);
  });

  it("always reach the highest value with at most five lines", () => {
    for (let max = 1; max < 3e6; max = Math.ceil(max * 1.07)) {
      const lines = ticks(max);
      expect(lines.at(-1)).toBeGreaterThanOrEqual(max);
      expect(lines.length).toBeLessThanOrEqual(5);
      expect(lines.every(Number.isInteger)).toBe(true);
    }
  });
});

it("a line ends at a gap", () => {
  expect(runs([null, 1, 2, null, null, 3])).toEqual([
    { from: 1, values: [1, 2] },
    { from: 5, values: [3] },
  ]);
  expect(runs([null, null])).toEqual([]);
});

describe("words", () => {
  it("when a model is unloaded", () => {
    expect(unloadText(undefined, 0)).toBeNull();
    expect(unloadText(20_000, 0)).toBe("unloads in less than a minute");
    expect(unloadText(-5_000, 0)).toBe("unloads in less than a minute");
    expect(unloadText(290_000, 0)).toBe("unloads in 5 min");
    expect(unloadText(Date.UTC(2300, 0), 0)).toBe("stays loaded");
  });

  it.each([
    ["request", "ENGINE_OOM", "The model did not fit into the graphics memory."],
    ["request", "constructor", "A request failed."],
    ["hub", "1006", "The connection broke, or the cloud could not be reached."],
    ["hub", "503", "The cloud answered with an error."],
    ["hub", "9999", "The connection to the cloud ended."],
  ] as const)("the error %s %s", (source, code, text) => {
    expect(errorText({ at: 1, source, code, count: 1 })).toBe(text);
  });

  it("seconds", () => {
    expect(formatSeconds(0)).toMatch(/^0 s$/);
    expect(formatSeconds(12_000)).toMatch(/^12 s$/);
  });
});
