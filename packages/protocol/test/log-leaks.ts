// What must never be in a log line (SECURITY §11, §14). The tests of the Worker and of the connector
// check every line they log with it. Private text is recognised by a marker: tests write prompts,
// answers, titles and instructions as `PROMPT-TEXT`, `ANSWER-TEXT`, `TITLE-TEXT` and so on.

const RULES: readonly (readonly [kind: string, pattern: RegExp])[] = [
  ["private text", /[A-Z]-TEXT/],
  ["API key", /llmh_[0-9A-Z]{12}_/i],
  // Session tokens, the secret of an API key, HMACs and hashes: 32 bytes as base64url or base64.
  ["token or hash", /(?<![\w+/-])[\w+/-]{43}(?![\w+/-])/],
  ["TOTP secret", /(?<!\w)[A-Z2-7]{32}(?!\w)/],
  ["login code", /(?<![\w.-])\d{6}(?![\w.-])/],
  ["recovery code", /(?<![\w-])[a-z2-7]{5}-[a-z2-7]{5}(?![\w-])/],
  ["password", /long-(?:\w+-)?password-\d/],
];

/** The texts in a value read from JSON, with the names of its fields. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...texts(inner)]);
}

/** The kinds of secret or private text in a log line; `secrets` are the fixed ones of the tests. */
export function leaksIn(line: string, secrets: Readonly<Record<string, string>>): string[] {
  let found: string[];
  try {
    found = texts(JSON.parse(line));
  } catch {
    found = [line];
  }
  const has = (test: (text: string) => boolean) => found.some(test);
  return [
    ...Object.entries(secrets)
      .filter(([, secret]) => has((text) => text.includes(secret)))
      .map(([name]) => name),
    ...RULES.filter(([, pattern]) => has((text) => pattern.test(text))).map(([kind]) => kind),
  ];
}

/** Collects what the watched lines contain, and names it without repeating it. */
export class LeakWatch {
  private leaks: string[] = [];
  /** So a test can prove that lines arrive here at all. */
  lines = 0;

  constructor(private readonly secrets: Readonly<Record<string, string>>) {}

  see(line: string): void {
    this.lines += 1;
    const kinds = leaksIn(line, this.secrets);
    if (kinds.length === 0) return;
    const msg = /"msg":"([^"\\]{1,80})"/.exec(line)?.[1];
    const named = msg !== undefined && leaksIn(msg, this.secrets).length === 0;
    const name = named ? msg : "a line without a safe name";
    this.leaks.push(`${name}: ${kinds.join(", ")}`);
  }

  /** The leaks since the last call. */
  take(): string[] {
    const { leaks } = this;
    this.leaks = [];
    return leaks;
  }

  /** For `afterEach`: fails the test that logged something it must not. */
  check(): void {
    const leaks = this.take();
    if (leaks.length > 0) {
      throw new Error(`Logged a secret or private text (SECURITY §11)\n${leaks.join("\n")}`);
    }
  }
}
