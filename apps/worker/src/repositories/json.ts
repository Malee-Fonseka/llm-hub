import type { z } from "zod";
import { log } from "../log.js";

/** Bad stored JSON must not fail the whole read: it is logged and replaced by `fallback`. */
export function parsedJson<T>(
  schema: z.ZodType<T>,
  value: unknown,
  fallback: T,
  column: string,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  log("warn", "db.bad_json", { column });
  return fallback;
}
