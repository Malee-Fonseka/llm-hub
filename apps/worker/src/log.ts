// Structured JSON logs (CLAUDE.md "Logging", SECURITY §11). Workers Logs indexes the fields.
// Never pass secrets, tokens, keys, passwords, TOTP codes, prompts or completions in `fields`.

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export function log(level: LogLevel, msg: string, fields: LogFields = {}): void {
  const line = JSON.stringify({ level, msg, ...fields });
  switch (level) {
    case "error":
      console.error(line);
      break;
    case "warn":
      console.warn(line);
      break;
    case "debug":
    case "info":
      console.log(line);
      break;
  }
}

/**
 * An error's message for a log line, truncated. Drizzle puts the bound values of a failed query in
 * its message (`Failed query: … params: …`); they can be hashes or user text, so they are cut off
 * and the database's own message is logged instead.
 */
export function errorText(error: unknown, max = 300): string {
  if (!(error instanceof Error)) return "unknown";
  const [text = "", ...values] = error.message.split("\nparams:");
  if (values.length === 0) return text.slice(0, max);
  const reason = error.cause instanceof Error ? `${error.cause.message} | ` : "";
  return `${reason}${text}`.slice(0, max);
}
