import { describe, expect, it } from "vitest";
import {
  changedSettings,
  endOfDay,
  expiresAt,
  formFor,
  parseKeyForm,
  type KeyForm,
} from "@/lib/key-form";
import type { ApiKey } from "@/lib/serving-api";

const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

const key: ApiKey = {
  id: "k1",
  name: "laptop",
  keyId: "abc",
  last4: "wxyz",
  allowedModels: ["qwen3:1.7b", "chat-default"],
  rpmLimit: 30,
  monthlyTokenQuota: 5000,
  expiresAt: NOW + DAY,
  lastUsedAt: null,
  status: "active",
};

const form = (change: Partial<KeyForm> = {}): KeyForm => ({
  ...formFor(),
  name: "laptop",
  ...change,
});

const errorsOf = (change: Partial<KeyForm>) => {
  const parsed = parseKeyForm(form(change), null, NOW);
  return parsed.ok ? {} : parsed.errors;
};

describe("parseKeyForm", () => {
  it("starts with the server's defaults", () => {
    expect(parseKeyForm(form(), null, NOW)).toEqual({
      ok: true,
      settings: {
        name: "laptop",
        allowedModels: null,
        rpmLimit: 20,
        monthlyTokenQuota: null,
        expiresAt: null,
      },
    });
  });

  it("reads back an existing key unchanged", () => {
    const parsed = parseKeyForm(formFor(key), key.expiresAt, NOW);
    expect(parsed.ok && changedSettings(key, parsed.settings)).toEqual({});
  });

  it("accepts an expired key that keeps its expiry", () => {
    const expired = { ...key, expiresAt: NOW - DAY };
    const parsed = parseKeyForm(formFor(expired), expired.expiresAt, NOW);
    expect(parsed.ok && parsed.settings.expiresAt).toBe(NOW - DAY);
  });

  it.each([
    ["", true],
    ["   ", true],
    ["x".repeat(64), false],
    [` ${"x".repeat(64)} `, false],
    ["x".repeat(65), true],
  ])("checks the name %j", (name, bad) => {
    expect(errorsOf({ name }).name !== undefined).toBe(bad);
  });

  it.each([
    ["1", false],
    ["1000", false],
    [" 20 ", false],
    ["0", true],
    ["1001", true],
    ["1.5", true],
    ["-1", true],
    ["1e2", true],
    ["", true],
    ["abc", true],
  ])("checks requests per minute %j", (rpm, bad) => {
    expect(errorsOf({ rpm }).rpm !== undefined).toBe(bad);
  });

  it.each([
    ["", false],
    ["1", false],
    ["1000000000", false],
    ["0", true],
    ["1000000001", true],
    ["1,000", true],
  ])("checks tokens per month %j", (quota, bad) => {
    expect(errorsOf({ quota }).quota !== undefined).toBe(bad);
  });

  it("wants 1 to 50 models unless all are allowed", () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `m${String(i)}`);
    expect(errorsOf({ allModels: false, models: [] }).models).toBeDefined();
    expect(errorsOf({ allModels: false, models: names(50) }).models).toBeUndefined();
    expect(errorsOf({ allModels: false, models: names(51) }).models).toBeDefined();
    expect(errorsOf({ allModels: true, models: [] }).models).toBeUndefined();
  });

  it("reports every mistake at once", () => {
    expect(
      Object.keys(errorsOf({ name: "", rpm: "0", quota: "0", expiry: "date", date: "" })).sort(),
    ).toEqual(["date", "name", "quota", "rpm"]);
  });
});

describe("expiry", () => {
  it("counts the presets from now", () => {
    const at = (expiry: KeyForm["expiry"]) => expiresAt({ expiry, date: "" }, null, NOW);
    expect(at("never")).toBeNull();
    expect(at("30")).toBe(NOW + 30 * DAY);
    expect(at("90")).toBe(NOW + 90 * DAY);
    expect(at("365")).toBe(NOW + 365 * DAY);
  });

  it("lasts until the end of the chosen day, local time", () => {
    const end = new Date(2026, 6, 1, 23, 59, 59, 999).getTime();
    expect(expiresAt({ expiry: "date", date: "2026-07-01" }, null, NOW)).toBe(end);
  });

  it("takes today but not yesterday", () => {
    expect(expiresAt({ expiry: "date", date: "2026-06-15" }, null, NOW)).toBeGreaterThan(NOW);
    expect(expiresAt({ expiry: "date", date: "2026-06-14" }, null, NOW)).toBeUndefined();
  });

  it.each(["", "2026-02-30", "2026-13-01", "tomorrow"])("refuses %j as a date", (date) => {
    expect(endOfDay(date)).toBeUndefined();
  });
});

describe("changedSettings", () => {
  const same = {
    name: key.name,
    allowedModels: key.allowedModels,
    rpmLimit: key.rpmLimit,
    monthlyTokenQuota: key.monthlyTokenQuota,
    expiresAt: key.expiresAt,
  };

  it("ignores the order of the models", () => {
    expect(
      changedSettings(key, { ...same, allowedModels: ["chat-default", "qwen3:1.7b"] }),
    ).toEqual({});
  });

  it("sends null to lift a limit", () => {
    expect(
      changedSettings(key, {
        ...same,
        allowedModels: null,
        monthlyTokenQuota: null,
        expiresAt: null,
      }),
    ).toEqual({ allowedModels: null, monthlyTokenQuota: null, expiresAt: null });
  });

  it("sends only what changed", () => {
    expect(changedSettings(key, { ...same, name: "desktop", rpmLimit: 5 })).toEqual({
      name: "desktop",
      rpmLimit: 5,
    });
  });
});
