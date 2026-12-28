import { afterAll, afterEach } from "vitest";
import { LeakWatch } from "../../../packages/protocol/test/log-leaks.js";

// Setup file: fails every test that logs a secret or private text (SECURITY §14), and keeps the lines for the tests.

export const NODE_TOKEN = "test-node-token-0123456789abcdef-0123456789";

const watch = new LeakWatch({ "node token": NODE_TOKEN });
let lines: string[] = [];

for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = (...args: unknown[]) => {
    const line = args.map(String).join(" ");
    watch.see(line);
    lines.push(line);
  };
}

/** What this test has logged under this name. */
export const logged = (msg: string): Record<string, unknown>[] =>
  lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.msg === msg);

afterEach(() => {
  lines = [];
  watch.check();
});
afterAll(() => {
  watch.check();
});
