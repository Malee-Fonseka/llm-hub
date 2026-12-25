import { pino, type DestinationStream, type Logger } from "pino";
import type { LogLevel } from "./config.js";

export type { Logger } from "pino";

/**
 * Structured JSON logs on stdout. Policy (SECURITY.md §11): never log the node token, the
 * Authorization header, or prompt/response content. Code logs frame types, ids and codes only;
 * redaction is a second line of defense.
 */
export function createLogger(level: LogLevel, destination?: DestinationStream): Logger {
  const options = {
    level,
    base: { service: "connector" },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        "token",
        "nodeToken",
        "config.nodeToken",
        "headers.authorization",
        "headers.Authorization",
        "*.headers.authorization",
        "*.headers.Authorization",
      ],
      censor: "[redacted]",
    },
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}

/**
 * Logs a repeating failure once when it starts and once when it recovers, instead of on every
 * attempt (for example `nvidia-smi` missing, checked every 30 s).
 */
export class FailureLog {
  private readonly failing = new Set<string>();

  constructor(private readonly log: Logger) {}

  fail(key: string, details: object, message: string): void {
    if (this.failing.has(key)) {
      this.log.debug(details, message);
      return;
    }
    this.failing.add(key);
    this.log.warn(details, message);
  }

  ok(key: string, message: string): void {
    if (this.failing.delete(key)) this.log.info({}, message);
  }
}
