// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALIAS_PATTERN,
  ALLOWLIST_MAX,
  CONTEXT_MAX,
  CONTEXT_MIN,
  DESCRIPTION_MAX,
  MESSAGE_MAX,
  MODEL_NAME_PATTERN,
  NAME_MAX,
  QUOTA_MAX,
  RPM_DEFAULT,
  RPM_MAX,
  SYSTEM_PROMPT_MAX,
} from "../src/lib/limits";

// The forms repeat the Worker's limits (the SPA does not import Worker code). This fails when one
// side changes alone.
const worker = (path: string) =>
  readFileSync(new URL(`../../worker/src/${path}`, import.meta.url), "utf8");

function numberIn(source: string, pattern: RegExp): number {
  const found = pattern.exec(source)?.[1];
  if (found === undefined) throw new Error(`Not found in the Worker's source: ${String(pattern)}`);
  return Number(found.replaceAll("_", ""));
}

describe("form limits match the Worker's", () => {
  const apps = worker("routes/api/apps.ts");

  it.each([
    ["requests per minute", RPM_MAX, /RPM_MAX = ([\d_]+);/],
    ["default requests per minute", RPM_DEFAULT, /RPM_DEFAULT = ([\d_]+);/],
    ["tokens per month", QUOTA_MAX, /QUOTA_MAX = ([\d_]+);/],
    ["allowlist", ALLOWLIST_MAX, /ALLOWLIST_MAX = ([\d_]+);/],
    ["name", NAME_MAX, /const name = z\.string\(\)\.trim\(\)\.min\(1\)\.max\((\d+)\)/],
    ["description", DESCRIPTION_MAX, /const description = [^;]*?\.max\((\d+)\)/],
  ])("%s", (_name, limit, pattern) => {
    expect(limit).toBe(numberIn(apps, pattern));
  });

  const models = worker("routes/api/models.ts");

  it.each([
    ["shortest context", CONTEXT_MIN, /contextLength: z\.number\(\)\.int\(\)\.min\((\d+)\)/],
    ["display name", NAME_MAX, /displayName: [^\n]*?\.max\((\d+)\)/],
    ["system prompt", SYSTEM_PROMPT_MAX, /systemPrompt: [^\n]*?\.max\((\d+)\)/],
  ])("%s", (_name, limit, pattern) => {
    expect(limit).toBe(numberIn(models, pattern));
  });

  it("chat messages", () => {
    const fields = worker("routes/api/chat-fields.ts");
    expect(MESSAGE_MAX).toBe(numberIn(fields, /MESSAGE_MAX = ([\d_]+);/));
  });

  it("presets", () => {
    const presets = worker("routes/api/presets.ts");
    expect(NAME_MAX).toBe(numberIn(presets, /const name = [^;]*?\.max\((\d+)\)/));
    expect(SYSTEM_PROMPT_MAX).toBe(numberIn(presets, /const systemPrompt = [^;]*?\.max\((\d+)\)/));
  });

  it("chat titles", () => {
    expect(NAME_MAX).toBe(numberIn(worker("routes/api/chat.ts"), /TITLE_MAX = (\d+);/));
  });

  it("model names and the longest context", () => {
    const limits = worker("../../../packages/protocol/src/limits.ts");
    expect(CONTEXT_MAX).toBe(numberIn(limits, /CONTEXT_MAX = ([\d_]+);/));
    expect(models).toContain(".max(CONTEXT_MAX)");
    expect(limits).toContain(`MODEL_NAME_PATTERN = ${String(MODEL_NAME_PATTERN)};`);
  });

  it("alias names", () => {
    expect(worker("services/models.ts")).toContain(`ALIAS_PATTERN = ${String(ALIAS_PATTERN)};`);
  });
});
