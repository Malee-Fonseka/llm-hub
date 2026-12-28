import { CONCURRENCY_MAX } from "@llm-hub/protocol";
import { z } from "zod";

/** Hosts for which a plain `ws://` hub URL is allowed (SECURITY.md §8, BACKLOG D13). */
export const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "host.docker.internal",
]);

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const hubUrl = z.url({ protocol: /^wss?$/, error: "must be a ws:// or wss:// URL" }).refine(
  (value) => {
    // An unparsable value is already reported by z.url().
    if (!URL.canParse(value)) return true;
    const url = new URL(value);
    return url.protocol === "wss:" || LOCAL_HOSTS.has(url.hostname);
  },
  { error: "must use wss:// (ws:// is allowed only for localhost and host.docker.internal)" },
);

/** More places to download models from: hosts, separated by commas. */
const modelSources = z
  .string()
  .transform((text) =>
    text
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host !== ""),
  )
  .pipe(
    z.array(
      z.string().regex(/^[a-z0-9][a-z0-9.-]*(:\d{1,5})?$/, {
        error: "must be host names such as registry.example.com, separated by commas",
      }),
    ),
  );

const wholeNumber = { error: `must be a whole number from 1 to ${String(CONCURRENCY_MAX)}` };
/** Requests at once. Ollama gets the same number (`docker-compose.yml`). */
const parallelRequests = z
  .string()
  .regex(/^\d+$/, wholeNumber)
  .transform(Number)
  .pipe(z.number().min(1, wholeNumber).max(CONCURRENCY_MAX, wholeNumber));

const portNumber = { error: "must be a port number from 1 to 65535" };
const localPort = z
  .string()
  .regex(/^\d{1,5}$/, portNumber)
  .transform(Number)
  .pipe(z.number().min(1, portNumber).max(65_535, portNumber));

/** The connector's environment (docs/reference/configuration.md §3). */
const envSchema = z.object({
  HUB_URL: hubUrl,
  NODE_TOKEN: z.string().min(32, { error: "must be at least 32 characters" }),
  NODE_ID: z.string().min(1).max(128),
  OLLAMA_URL: z.url({ protocol: /^https?$/ }).default("http://ollama:11434"),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  MODEL_SOURCES: modelSources.default([]),
  PARALLEL_REQUESTS: parallelRequests.default(1),
  HISTORY_FILE: z.string().optional(),
  LOCAL_PAGE: z.enum(["0", "1"], { error: "must be 0 or 1" }).default("1"),
  LOCAL_PORT: localPort.optional(),
  LOCAL_ADDRESS: z.enum(["127.0.0.1", "0.0.0.0"]).default("127.0.0.1"),
});

export interface Config {
  readonly hubUrl: string;
  readonly nodeToken: string;
  readonly nodeId: string;
  readonly ollamaUrl: string;
  readonly logLevel: LogLevel;
  readonly modelSources: readonly string[];
  readonly parallelRequests: number;
  /** The SQLite file of the history on the PC; without it, none is stored. */
  readonly historyFile: string | undefined;
  /** The port of the local page; without it, none is opened. */
  readonly localPort: number | undefined;
  /** `0.0.0.0` is for a container, where Docker decides who can reach the port. */
  readonly localAddress: string;
}

export type ConfigResult =
  | { readonly ok: true; readonly config: Config }
  /** One line per problem: variable name and what is wrong. Never contains a value. */
  | { readonly ok: false; readonly problems: readonly string[] };

export function loadConfig(env: Readonly<Record<string, string | undefined>>): ConfigResult {
  // Empty strings count as unset, so `NODE_ID=` in a .env file reports "required".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ""));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => {
        const name = String(issue.path[0]);
        return issue.code === "invalid_type" ? `${name}: required` : `${name}: ${issue.message}`;
      }),
    };
  }
  const e = parsed.data;
  return {
    ok: true,
    config: {
      hubUrl: e.HUB_URL,
      nodeToken: e.NODE_TOKEN,
      nodeId: e.NODE_ID,
      ollamaUrl: e.OLLAMA_URL,
      logLevel: e.LOG_LEVEL,
      modelSources: e.MODEL_SOURCES,
      parallelRequests: e.PARALLEL_REQUESTS,
      historyFile: e.HISTORY_FILE,
      localPort: e.LOCAL_PAGE === "0" ? undefined : e.LOCAL_PORT,
      localAddress: e.LOCAL_ADDRESS,
    },
  };
}
