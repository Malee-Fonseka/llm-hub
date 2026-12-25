import { describe, expect, it } from "vitest";
import { captureLogger, TOKEN } from "./helpers.js";
import { logWatch } from "./log-guard.js";

// The guard itself (log-guard.ts): it is useless if lines pass it by.

describe("the log guard", () => {
  it("sees every line of a test's logger", () => {
    const { log } = captureLogger();
    log.debug({ err: `Bearer ${TOKEN}` }, "leaked");
    log.child({ part: "ops" }).error({ err: "PROMPT-TEXT" }, "leaked too");
    expect(logWatch.take()).toEqual(["leaked: node token", "leaked too: private text"]);
  });

  it("reports what only the redaction kept out", () => {
    captureLogger().log.info({ nodeToken: TOKEN }, "leaked");
    expect(logWatch.take()).toEqual(["leaked: redacted value"]);
  });
});
