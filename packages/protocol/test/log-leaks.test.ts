import { describe, expect, it } from "vitest";
import { LeakWatch, leaksIn } from "./log-leaks.js";

const SECRETS = { "node token": "the-node-token" };
const line = (fields: object) => JSON.stringify({ level: "info", msg: "x.happened", ...fields });

describe("the check for secrets in log lines", () => {
  it.each([
    ["node token", { error: "bad header Bearer the-node-token" }],
    ["private text", { error: "cannot read PROMPT-TEXT" }],
    ["private text", { nested: { list: ["TITLE-TEXT"] } }],
    ["API key", { key: `llmh_0123456789AB_${"a".repeat(43)}` }],
    ["token or hash", { session: "aB3_-".repeat(9).slice(0, 43) }],
    ["token or hash", { hash: `sha ${"a+/9".repeat(11).slice(0, 43)}=` }],
    ["TOTP secret", { secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" }],
    ["login code", { reason: "wrong code 123456" }],
    ["recovery code", { code: "ab2cd-ef3gh" }],
    ["password", { value: "a-long-enough-password-123" }],
  ])("finds a %s", (kind, fields) => {
    expect(leaksIn(line(fields), SECRETS)).toContain(kind);
  });

  it("finds them in a line that is not JSON", () => {
    expect(leaksIn("Error: ANSWER-TEXT the-node-token", SECRETS)).toEqual([
      "node token",
      "private text",
    ]);
  });

  it("accepts what our lines contain", () => {
    const fields = {
      requestId: "0193b7f2-6c1e-7a3b-8c4d-123456789012",
      time: "2026-12-21T06:19:55.453Z",
      totalMs: 123456,
      keyId: "0123456789AB",
      model: "qwen3:1.7b",
      route: "/api/conversations/:id",
      version: "0.40.22",
    };
    expect(leaksIn(line(fields), SECRETS)).toEqual([]);
  });

  it("names the line and the kind, and never the secret", () => {
    const watch = new LeakWatch(SECRETS);
    watch.see(line({}));
    expect(watch.take()).toEqual([]);
    watch.see(line({ a: "the-node-token", b: "PROMPT-TEXT" }));
    expect(watch.lines).toBe(2);
    expect(watch.take()).toEqual(["x.happened: node token, private text"]);
    watch.see(line({ a: "the-node-token" }));
    expect(() => {
      watch.check();
    }).toThrow(/x\.happened: node token$/);
    watch.check(); // reported once
    watch.see('{"msg":"hello the-node-token"}');
    expect(watch.take()).toEqual(["a line without a safe name: node token"]);
  });
});
