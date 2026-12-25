import { env } from "cloudflare:workers";
import { afterAll, afterEach, vi } from "vitest";
import { LeakWatch } from "../../../packages/protocol/test/log-leaks.js";

// Setup file: fails every test that logs a secret or private text (SECURITY §14). All logs go
// through `console` (lint rule `no-console`), those of NodeHub too: it runs in the same isolate.

const watch = new LeakWatch({
  "node token": env.NODE_TOKEN,
  "TOTP encryption key": env.TOTP_ENC_KEY,
  "API key pepper": env.API_KEY_PEPPER,
});
/** For the tests of this file. */
export const logWatch = watch;

type Print = (...args: unknown[]) => void;
const watched =
  (print: Print): Print =>
  (...args) => {
    watch.see(args.map(String).join(" "));
    print(...args);
  };

for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = watched(console[level].bind(console));
}

// A test that replaces a `console` method must not hide its lines.
const spyOn = vi.spyOn.bind(vi) as (target: object, method: never) => ReturnType<typeof vi.fn>;
vi.spyOn = ((target: object, method: never) => {
  const spy = spyOn(target, method);
  if (target !== console) return spy;
  const replace = spy.mockImplementation.bind(spy);
  spy.mockImplementation = (print) => replace(watched(print as Print));
  return spy;
}) as typeof vi.spyOn;

afterEach(() => {
  watch.check();
});
// Lines that came after the last test, for example of a closing socket.
afterAll(() => {
  watch.check();
});
