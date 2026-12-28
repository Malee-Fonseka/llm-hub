// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { actionLabel, auditFacts, auditTarget } from "@/lib/audit";
import { formatDate } from "@/lib/format";
import { appLabel, failureReason, groupByDay, readFilters, writeFilters } from "@/lib/logs";
import type { AuditEntry } from "@/lib/logs-api";

describe("log filters in the address", () => {
  const read = (query: string) => readFilters(new URLSearchParams(query));
  const NONE = { days: 7, app: undefined, model: undefined, status: undefined, source: undefined };

  it("survive being written and read again", () => {
    const filters = {
      days: 30,
      app: "a1",
      model: "hf.co/x/y:Q4_K_M",
      status: "error",
      source: "api",
    };
    expect(read(writeFilters(filters).toString())).toEqual(filters);
  });

  it("stay out of the address when they are not set", () => {
    expect(writeFilters({ days: 7, app: "", status: undefined }).toString()).toBe("");
    expect(read("")).toEqual(NONE);
  });

  it("ignore what cannot be right", () => {
    expect(read("days=1000&status=maybe&source=moon&app=&model=")).toEqual(NONE);
    expect(read("days=x")).toEqual(NONE);
    expect(read("source=playground")).toEqual(NONE); // gone since version 2
  });
});

describe("why a request failed", () => {
  it("has a sentence for every code that the log can hold", () => {
    const doc = readFileSync(new URL("../../../docs/reference/api.md", import.meta.url), "utf8");
    const from = doc.indexOf("### `/v1` error format and codes");
    const table = doc.slice(from, doc.indexOf("Internal (protocol) codes", from));
    const codes = table
      .split("\n")
      .filter((line) => /^\| \d{3} \|/.test(line))
      .flatMap((line) =>
        [...(line.split("|")[2] ?? "").matchAll(/`(\w+)`/g)].map((m) => m[1] ?? ""),
      );
    // Refused before the request is read, so they are never logged.
    const never = [
      "invalid_request",
      "unsupported_parameter",
      "invalid_api_key",
      "https_required",
      "not_found",
      "request_too_large",
    ];
    expect(codes).toEqual(expect.arrayContaining([...never, "node_offline", "queue_timeout"]));
    const general = failureReason("from_the_future");
    for (const code of codes.filter((c) => !never.includes(c))) {
      expect(failureReason(code), code).not.toBe(general);
    }
    expect(failureReason(null)).toBe(general);
  });
});

describe("days", () => {
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2026, 11, day, hour, minute).getTime();
  const now = at(23, 9);

  it("change at midnight in the owner's time zone, and are not repeated", () => {
    const times = [at(23, 8), at(23, 0), at(22, 23, 59), at(22, 0), at(21, 23, 59), at(1, 5)];
    const groups = groupByDay(
      times.map((time) => ({ at: time })),
      now,
    );
    expect(groups.map((g) => [g.label, g.entries.map((e) => e.at)])).toEqual([
      ["Today", times.slice(0, 2)],
      ["Yesterday", times.slice(2, 4)],
      [formatDate(at(21, 12)), times.slice(4, 5)],
      [formatDate(at(1, 12)), times.slice(5)],
    ]);
    expect(groupByDay([], now)).toEqual([]);
  });
});

describe("audit texts", () => {
  const entry = (change: Partial<AuditEntry>): AuditEntry => ({
    id: "1",
    at: 1,
    action: "app.create",
    targetType: null,
    targetId: null,
    details: null,
    ip: null,
    ...change,
  });
  const names = new Map([["a1", "Notes script"]]);

  it("name the action, and show an unknown one as it is stored", () => {
    expect(actionLabel("node.pause")).toBe("PC paused");
    for (const kind of ["pull", "delete", "unload"]) {
      expect(actionLabel(`model.${kind}`)).toMatch(/^Model /);
    }
    expect(actionLabel("node.future")).toBe("node.future");
    expect(actionLabel("app.delete")).toBe("Application deleted");
    expect(actionLabel("app.archive")).toBe("Application archived"); // old rows
  });

  it("say what it was about", () => {
    const target = (change: Partial<AuditEntry>) => auditTarget(entry(change), names);
    expect(target({ targetType: "app", targetId: "a1" })).toBe("Notes script");
    const gone = { targetType: "app", targetId: "a2" };
    expect(target(gone)).toBe("Deleted application");
    expect(auditTarget(entry(gone), undefined)).toBe("Unknown application");
    expect(target({ ...gone, action: "app.delete", details: { name: "Old", keys: 1 } })).toBe(
      "Old",
    );
    const key = { targetType: "api_key", targetId: "k1" };
    expect(target({ ...key, details: { appId: "a1", keyId: "pub" } })).toBe("pub (Notes script)");
    expect(target({ ...key, details: { appId: "a2", keyId: "pub" } })).toBe(
      "pub (Deleted application)",
    );
    expect(target({ ...key, details: { keyId: "pub" } })).toBe("pub");
    expect(appLabel(undefined, "a1")).toBe("Unknown application"); // the list has not loaded
    expect(target(key)).toBe("k1");
    expect(target({ targetType: "model", targetId: "qwen3:1.7b" })).toBe("qwen3:1.7b");
    expect(target({ targetType: "admin", targetId: "u1" })).toBeNull();
    expect(target({})).toBeNull();
  });

  it("list the details in words, and unknown ones as they are stored", () => {
    const facts = (action: string, details: AuditEntry["details"]) =>
      auditFacts({ action, details }, names);
    expect(
      facts("node.disconnected", {
        connectionId: "c1",
        code: 4000,
        wasClean: true,
        hadHello: false,
      }),
    ).toEqual([
      ["Reason", "Replaced by a newer connection"],
      ["Connection", "c1"],
      ["Close code", "4000"],
      ["Closed properly", "Yes"],
      ["Was ready", "No"],
    ]);
    expect(facts("node.disconnected", { code: 4999 })).toEqual([["Close code", "4999"]]);
    expect(facts("key.create", { appId: "a1", keyId: "pub" })).toEqual([
      ["Application", "Notes script"],
      ["Key ID", "pub"],
    ]);
    expect(facts("model.update", { displayName: null, future: 1 })).toEqual([
      ["Display name", "–"],
      ["future", "1"],
    ]);
    expect(facts("auth.logout", null)).toEqual([]);
  });
});
