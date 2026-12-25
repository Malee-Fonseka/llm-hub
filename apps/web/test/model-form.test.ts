// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isLongContext, modelFormFor, parseModelForm, type ModelForm } from "../src/lib/model-form";
import type { Model } from "../src/lib/serving-api";

const model = (change: Partial<Model> = {}): Model => ({
  name: "qwen3:1.7b",
  installed: true,
  exposed: true,
  loaded: false,
  vramMb: null,
  family: "qwen3",
  parameterSize: "2.0B",
  quantization: "Q4_K_M",
  sizeBytes: 1,
  capabilities: ["completion", "thinking"],
  displayName: null,
  contextLength: 4096,
  maxContextLength: 40_960,
  maxOutputTokens: 1024,
  defaultParams: {},
  systemPrompt: null,
  ...change,
});

/** What saving sends after typing `typed` into the form of `stored`. */
const parse = (typed: Partial<ModelForm>, stored = model()) =>
  parseModelForm({ ...modelFormFor(stored), ...typed }, stored);

const FULL = model({
  displayName: "Small",
  defaultParams: { temperature: 0.7, top_p: 0.9, seed: 7, think: true },
  systemPrompt: "Be brief.",
});

describe("the model settings form", () => {
  it.each([
    ["a new model", model()],
    ["every setting", FULL],
    ["thinking switched off", model({ defaultParams: { think: false } })],
    ["a context over the model's own limit", model({ maxContextLength: 2048 })],
  ])("changes nothing when nothing was typed: %s", (_label, stored) => {
    expect(parse({}, stored)).toEqual({ ok: true, changes: {} });
  });

  it("sends only what changed, and all default parameters together", () => {
    expect(parse({ displayName: " Tiny " }, FULL)).toEqual({
      ok: true,
      changes: { displayName: "Tiny" },
    });
    expect(parse({ contextLength: "8192", maxOutputTokens: "8192" })).toEqual({
      ok: true,
      changes: { contextLength: 8192, maxOutputTokens: 8192 },
    });
    expect(parse({ temperature: "1,5" }, FULL)).toEqual({
      ok: true,
      changes: { defaultParams: { temperature: 1.5, top_p: 0.9, seed: 7, think: true } },
    });
    expect(parse({ think: true })).toEqual({
      ok: true,
      changes: { defaultParams: { think: true } },
    });
  });

  it("clears what was emptied", () => {
    const empty = { displayName: "", systemPrompt: "  ", temperature: "", topP: "", seed: "" };
    expect(parse({ ...empty, think: false }, FULL)).toEqual({
      ok: true,
      changes: { displayName: null, systemPrompt: null, defaultParams: {} },
    });
  });

  it("drops stored thinking when the model can no longer think", () => {
    const stored = model({ capabilities: ["completion"], defaultParams: { think: true } });
    expect(parse({ seed: "1" }, stored)).toEqual({
      ok: true,
      changes: { defaultParams: { seed: 1 } },
    });
  });

  it.each<[Partial<ModelForm>, keyof ModelForm]>([
    [{ displayName: "x".repeat(65) }, "displayName"],
    [{ systemPrompt: "x".repeat(8001) }, "systemPrompt"],
    [{ contextLength: "" }, "contextLength"],
    [{ contextLength: "511" }, "contextLength"],
    [{ contextLength: "40961" }, "contextLength"],
    [{ contextLength: "4096.5" }, "contextLength"],
    [{ maxOutputTokens: "0" }, "maxOutputTokens"],
    [{ maxOutputTokens: "4097" }, "maxOutputTokens"],
    [{ contextLength: "512" }, "maxOutputTokens"], // 1024 is stored
    [{ temperature: "2.1" }, "temperature"],
    [{ temperature: "-1" }, "temperature"],
    [{ temperature: "warm" }, "temperature"],
    [{ topP: "1.01" }, "topP"],
    [{ seed: "1.5" }, "seed"],
    [{ seed: "99999999999999999999" }, "seed"],
  ])("refuses %o", (typed, field) => {
    const parsed = parse(typed);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(Object.keys(parsed.errors)).toEqual([field]);
  });

  it("accepts the limits", () => {
    const unknown = model({ maxContextLength: null });
    const typed = { contextLength: "131072", temperature: "2", topP: "0", seed: "-3" };
    expect(parse(typed, unknown)).toEqual({
      ok: true,
      changes: { contextLength: 131_072, defaultParams: { temperature: 2, top_p: 0, seed: -3 } },
    });
    expect(parse({ contextLength: "131073" }, unknown).ok).toBe(false);
  });

  it("knows a long context", () => {
    expect(isLongContext("8192")).toBe(false);
    expect(isLongContext("8193")).toBe(true);
    expect(isLongContext("a lot")).toBe(false);
  });
});
