import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../src/log.js";
import { logWatch } from "./log-guard.js";
import { closeAll, connect } from "./node-helpers.js";

// The guard itself (log-guard.ts): it is useless if lines pass it by.

afterEach(() => {
  vi.restoreAllMocks();
  closeAll();
});

describe("the log guard", () => {
  it.each(["debug", "info", "warn", "error"] as const)("sees a %s line", (level) => {
    log(level, "x.leaked", { error: `Bearer ${env.TOTP_ENC_KEY}` });
    expect(logWatch.take()).toEqual([expect.stringMatching(/^x\.leaked: TOTP encryption key/)]);
  });

  it("sees lines that a test catches", () => {
    const print = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    log("warn", "x.leaked", { title: "TITLE-TEXT" });
    expect(print).toHaveBeenCalledOnce();
    expect(logWatch.take()).toEqual(["x.leaked: private text"]);
  });

  it("sees the lines of NodeHub", async () => {
    const before = logWatch.lines;
    const connector = await connect();
    await connector.hello();
    expect(logWatch.lines).toBeGreaterThan(before);
  });
});
