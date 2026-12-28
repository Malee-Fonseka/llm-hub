import { LOCAL_HOSTS } from "@llm-hub/worker/middleware/https-only";
import { InvalidEnvError, secrets } from "@llm-hub/worker/settings";
import { z } from "zod";

/** Why this cannot be the address of the site, or undefined. */
function problemOf(url: URL | null): string | undefined {
  if (url === null || !["https:", "http:"].includes(url.protocol)) {
    return "must be an address like https://llm-hub.example.com";
  }
  // Passwords and keys are sent to it.
  if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
    return "must start with https:// (http:// is for localhost only)";
  }
  if (url.href !== `${url.origin}/`) return "must end after the host name or port";
  return undefined;
}

/** The site as its visitors see it, as an origin. */
const publicUrl = z.string({ error: "missing" }).transform((text, ctx) => {
  const url = URL.parse(text.trim());
  const message = problemOf(url);
  if (url !== null && message === undefined) return url.origin;
  ctx.addIssue({ code: "custom", message: message ?? "" });
  return z.NEVER;
});

const schema = z.object({
  PUBLIC_URL: publicUrl,
  ...secrets,
  DATABASE_FILE: z.string().default("llm-hub.db"),
  /** For the command `backup`. A copy on another machine is still needed. */
  BACKUP_FOLDER: z.string().default("backups"),
  /** Whoever reaches this port without the proxy can claim any address (`visit.ts`). */
  HOST: z.union([z.ipv4(), z.ipv6()], { error: "must be an IP address" }).default("127.0.0.1"),
  PORT: z.coerce
    .number({ error: "must be a number" })
    .int({ error: "must be a whole number" })
    .min(0, { error: "must be a port" })
    .max(65_535, { error: "must be a port" })
    .default(8080),
});

export type ServerSettings = Readonly<z.infer<typeof schema>>;

/** The settings of the process. Throws `InvalidEnvError`, which names what is wrong but no value. */
export function loadSettings(env: Readonly<Record<string, string | undefined>>): ServerSettings {
  // An empty line in a settings file is a setting that was not made.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const result = schema.safeParse(present);
  if (result.success) return result.data;
  throw new InvalidEnvError(
    result.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`),
  );
}
