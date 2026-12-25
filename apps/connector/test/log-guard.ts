import { afterAll, afterEach } from "vitest";
import { LeakWatch } from "../../../packages/protocol/test/log-leaks.js";

// Setup file: fails every test that logs a secret or private text (SECURITY §14). `captureLogger`
// (helpers.ts) shows it every line; `redact` in src/log.ts must not be what makes a test pass, so
// a redacted value counts as a leak too.

/** The node token of the tests. */
export const TOKEN = "test-node-token-0123456789abcdef-XYZ";

export const logWatch = new LeakWatch({ "node token": TOKEN, "redacted value": "[redacted]" });

afterEach(() => {
  logWatch.check();
});
afterAll(() => {
  logWatch.check();
});
