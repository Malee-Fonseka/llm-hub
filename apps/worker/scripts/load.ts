const SEQUENTIAL = 50;
/** Each speed is measured this often. */
const ROUNDS = 2;
/** Of questions with one key at once, `parallel` run, four wait (ARCH §3) and these are refused. */
const WAITING = 4;
const REFUSED = 5;
const REFUSAL = "key_queue_full";

const TIMEOUT_MS = 180_000;
const SHORT = { prompt: "Say hello in one short sentence.", max_tokens: 24 };
/** Long enough that all questions at once arrive before the first answer ends. */
const LONG = { prompt: "Count from 1 to 200, one number per line.", max_tokens: 200 };

export interface LoadTarget {
  readonly site: URL;
  readonly apiKey: string;
  readonly model: string;
  /** `PARALLEL_REQUESTS` of the PC. */
  readonly parallel?: number;
  readonly fetch?: typeof fetch;
}

/** One question: how it ended and when. Never the answer itself. */
interface Result {
  /** `ok`, an error code of the API, or what went wrong with the connection. */
  readonly outcome: string;
  readonly retryAfter: string | null;
  /** Until the response started, which on `/v1` is the first token. */
  readonly firstMs: number;
  readonly totalMs: number;
  readonly startedAt: number;
  /** Written by the model; 0 when unknown. */
  readonly tokens: number;
}

export interface LoadReport {
  readonly lines: readonly string[];
  /** Empty: everything went as designed. */
  readonly problems: readonly string[];
}

const atOnce = (parallel: number) => parallel + WAITING + REFUSED;

/** How many questions `runLoad` asks. A key may ask 100 per minute, so it stays below that. */
export const questions = (parallel: number): number =>
  1 + SEQUENTIAL + ROUNDS + (parallel > 1 ? ROUNDS * parallel : 0) + atOnce(parallel) + 1;

/**
 * Sends a small load through the public API: a question that loads the model, 50 one after the other,
 * some long ones to measure the speed, more at once than there is room for, and one at the end. It stops
 * early when a question fails that should not.
 */
export async function runLoad(target: LoadTarget): Promise<LoadReport> {
  const parallel = target.parallel ?? 1;
  const lines: string[] = [];
  const problems: string[] = [];

  const first = await ask(target, SHORT);
  lines.push(`Warm-up: ${first.outcome}, ${seconds(first.totalMs)}`);
  if (first.outcome !== "ok") return { lines, problems: [`warm-up: ${first.outcome}`] };

  const answered: Result[] = [];
  for (let n = 1; n <= SEQUENTIAL; n++) {
    const result = await ask(target, SHORT);
    if (result.outcome !== "ok") {
      problems.push(`question ${String(n)} of ${String(SEQUENTIAL)}: ${result.outcome}`);
      break;
    }
    answered.push(result);
  }
  lines.push(`One after the other: ${String(answered.length)} of ${String(SEQUENTIAL)} answered`);
  lines.push(...times(answered));
  if (problems.length > 0) return { lines, problems };

  for (const together of parallel > 1 ? [1, parallel] : [1]) {
    const rounds: Result[][] = [];
    for (let n = 0; n < ROUNDS; n++) rounds.push(await askAtOnce(target, together));
    const failed = rounds.flat().find(({ outcome }) => outcome !== "ok");
    if (failed !== undefined) {
      return { lines, problems: [`speed with ${String(together)}: ${failed.outcome}`] };
    }
    lines.push(...speed(rounds));
  }

  const asked = atOnce(parallel);
  const burst = await askAtOnce(target, asked);
  const ok = burst.filter(({ outcome }) => outcome === "ok");
  const refused = burst.filter(({ outcome }) => outcome === REFUSAL);
  lines.push(
    `At once: ${String(ok.length)} of ${String(asked)} answered, ${String(refused.length)} refused with ${REFUSAL}`,
    ...times(ok),
  );
  for (const { outcome } of burst) {
    if (outcome !== "ok" && outcome !== REFUSAL) problems.push(`at once: ${outcome}`);
  }
  if (ok.length === asked) {
    problems.push("at once: the queue was not filled, so its limit was not tested");
  } else if (refused.length !== REFUSED) {
    problems.push(
      `at once: ${String(refused.length)} refused, not ${String(REFUSED)}. Does the PC have PARALLEL_REQUESTS=${String(parallel)}?`,
    );
  }
  if (refused.some(({ retryAfter }) => retryAfter === null)) {
    problems.push("at once: refused without Retry-After");
  }

  const last = await ask(target, SHORT);
  lines.push(`Afterwards: ${last.outcome}, ${seconds(last.totalMs)}`);
  if (last.outcome !== "ok") problems.push(`afterwards: ${last.outcome}`);
  return { lines, problems };
}

const askAtOnce = (target: LoadTarget, count: number) =>
  Promise.all(Array.from({ length: count }, () => ask(target, LONG)));

async function ask(
  { site, apiKey, model, fetch: post = fetch }: LoadTarget,
  { prompt, max_tokens }: typeof SHORT,
): Promise<Result> {
  const start = performance.now();
  let firstMs = 0;
  let retryAfter: string | null = null;
  let tokens = 0;
  const end = (outcome: string): Result => ({
    outcome,
    retryAfter,
    firstMs,
    totalMs: performance.now() - start,
    startedAt: start,
    tokens,
  });
  try {
    const response = await post(new URL("/v1/chat/completions", site), {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        max_tokens,
        stream: true,
        stream_options: { include_usage: true },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    firstMs = performance.now() - start;
    retryAfter = response.headers.get("Retry-After");
    const body = await response.text();
    tokens = Number(/"completion_tokens":(\d+)/.exec(body)?.[1] ?? 0);
    if (response.ok) return end(body.endsWith("data: [DONE]\n\n") ? "ok" : "answer cut off");
    const code = /"code":"([a-z_]+)"/.exec(body)?.[1];
    return end(code ?? `status ${String(response.status)}`);
  } catch (error) {
    return end(`no answer (${error instanceof Error ? error.name : "Error"})`);
  }
}

/** Tokens per second while writing: of one answer, and of all that ran together. */
function speed(rounds: readonly (readonly Result[])[]): string[] {
  const perSecond = (tokens: number, ms: number) => (ms > 0 ? tokens / (ms / 1000) : 0);
  const each = rounds.flat().map((r) => perSecond(r.tokens, r.totalMs - r.firstMs));
  const all = rounds.map((round) => {
    const from = Math.min(...round.map((r) => r.startedAt + r.firstMs));
    const to = Math.max(...round.map((r) => r.startedAt + r.totalMs));
    return perSecond(
      round.reduce((sum, r) => sum + r.tokens, 0),
      to - from,
    );
  });
  const mean = (values: number[]) =>
    String(Math.round(values.reduce((sum, v) => sum + v, 0) / values.length));
  const count = rounds[0]?.length ?? 0;
  const together = count === 1 ? "" : `, ${mean(all)} together`;
  return [
    `Speed with ${String(count)} at a time: ${mean(each)} tokens per second each${together}`,
    ...times(rounds.flat()),
  ];
}

function times(results: readonly Result[]): string[] {
  if (results.length === 0) return [];
  const line = (name: string, values: number[]) => {
    const sorted = values.sort((a, b) => a - b);
    const middle = sorted[Math.floor(sorted.length / 2)] ?? 0;
    return `  ${name}: ${seconds(middle)} typical, ${seconds(sorted.at(-1) ?? 0)} slowest`;
  };
  return [
    line(
      "first word",
      results.map(({ firstMs }) => firstMs),
    ),
    line(
      "whole answer",
      results.map(({ totalMs }) => totalMs),
    ),
  ];
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
