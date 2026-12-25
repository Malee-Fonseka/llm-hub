// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parsePresetForm, presetFormFor } from "../src/lib/preset-form";

const EMPTY = { ...presetFormFor(undefined, "chat-default"), name: "Tutor" };

describe("the preset form", () => {
  it("leaves empty settings to the model", () => {
    expect(parsePresetForm({ ...EMPTY, name: "  Tutor ", systemPrompt: "  \n" })).toEqual({
      ok: true,
      fields: { name: "Tutor", model: "chat-default", systemPrompt: null, params: {} },
    });
  });

  it("gives back a stored preset unchanged", () => {
    const fields = {
      name: "Coder",
      model: "gone:1b",
      systemPrompt: "Write code.",
      params: { temperature: 0, top_p: 0.9, max_tokens: 500, think: false },
    };
    expect(parsePresetForm(presetFormFor({ id: "p1", ...fields }, "chat-default"))).toEqual({
      ok: true,
      fields,
    });
  });

  it.each([
    ["name", " "],
    ["name", "x".repeat(65)],
    ["model", ""],
    ["systemPrompt", "x".repeat(8_001)],
    ["temperature", "2.1"],
    ["temperature", "warm"],
    ["topP", "1.5"],
    ["maxTokens", "0"],
    ["maxTokens", "1.5"],
  ])("refuses %s %j", (key, value) => {
    const parsed = parsePresetForm({ ...EMPTY, [key]: value });
    expect(parsed.ok ? [] : Object.keys(parsed.errors)).toEqual([key]);
  });
});
