import type { DatabaseSync } from "node:sqlite";

// The numbers behind the three charts of the local page (API.md §5).

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type ChartDays = 1 | 7 | 30;

/** How a time is divided: `count` steps of `stepMs`, and shorter ones for the graphics card. */
const STEPS: Readonly<Record<ChartDays, { stepMs: number; count: number; gpuStepMs: number }>> = {
  1: { stepMs: HOUR, count: 24, gpuStepMs: 5 * MIN },
  7: { stepMs: 6 * HOUR, count: 28, gpuStepMs: HOUR },
  30: { stepMs: DAY, count: 30, gpuStepMs: 6 * HOUR },
};

/** `at` is the start of a step. Steps without numbers are left out. */
export interface Charts {
  readonly from: number;
  readonly to: number;
  readonly stepMs: number;
  readonly gpuStepMs: number;
  readonly tokens: readonly {
    readonly at: number;
    readonly model: string;
    readonly requests: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
  }[];
  readonly firstToken: readonly {
    readonly at: number;
    readonly typicalMs: number;
    readonly slowestMs: number;
  }[];
  readonly gpu: readonly {
    readonly at: number;
    readonly utilPct: number | null;
    readonly vramUsedMb: number | null;
    readonly vramTotalMb: number | null;
    readonly tempC: number | null;
    readonly powerW: number | null;
  }[];
}

/** SQLite divides numbers from here with decimals; the CAST makes it the number of the step. */
const step = (column: string) => `CAST((${column} - :from) / :step AS INTEGER)`;

/** `offsetMin`: how far the viewer's clock is ahead of UTC, so that a day begins at midnight. */
export function readCharts(
  db: DatabaseSync,
  now: number,
  days: ChartDays,
  offsetMin: number,
): Charts {
  const { stepMs, count, gpuStepMs } = STEPS[days];
  const offset = offsetMin * MIN;
  const to = (Math.floor((now + offset) / stepMs) + 1) * stepMs - offset;
  const from = to - count * stepMs;
  // Safe: the columns and their types are the ones selected here, from STRICT tables.
  const rows = <T>(sql: string, ms: number) =>
    db.prepare(sql).all({ from, to, step: ms }) as unknown as (T & { n: number })[];
  const at = ({ n }: { n: number }, ms: number) => from + n * ms;

  const tokens = rows<Omit<Charts["tokens"][number], "at">>(
    `SELECT ${step("ended_at")} AS n, model, count(*) AS requests,
       coalesce(sum(prompt_tokens), 0) AS promptTokens,
       coalesce(sum(completion_tokens), 0) AS completionTokens
     FROM requests WHERE ended_at >= :from AND ended_at < :to
     GROUP BY n, model ORDER BY n, model`,
    stepMs,
  );
  const firstToken = rows<{ typicalMs: number; slowestMs: number }>(
    `SELECT n, max(CASE WHEN place = (total + 1) / 2 THEN ms END) AS typicalMs, max(ms) AS slowestMs
     FROM (
       SELECT n, ms, row_number() OVER (PARTITION BY n ORDER BY ms) AS place,
         count(*) OVER (PARTITION BY n) AS total
       FROM (SELECT ${step("ended_at")} AS n, first_token_ms AS ms FROM requests
         WHERE ended_at >= :from AND ended_at < :to AND first_token_ms IS NOT NULL)
     ) GROUP BY n ORDER BY n`,
    stepMs,
  );
  const gpu = rows<Omit<Charts["gpu"][number], "at">>(
    `SELECT ${step("bucket_at")} AS n, max(util_pct) AS utilPct, max(vram_used_mb) AS vramUsedMb,
       max(vram_total_mb) AS vramTotalMb, max(temp_c) AS tempC, max(power_w) AS powerW
     FROM gpu_peaks WHERE bucket_at >= :from AND bucket_at < :to GROUP BY n ORDER BY n`,
    gpuStepMs,
  );
  return {
    from,
    to,
    stepMs,
    gpuStepMs,
    tokens: tokens.map((r) => ({
      at: at(r, stepMs),
      model: r.model,
      requests: r.requests,
      promptTokens: r.promptTokens,
      completionTokens: r.completionTokens,
    })),
    firstToken: firstToken.map((r) => ({
      at: at(r, stepMs),
      typicalMs: r.typicalMs,
      slowestMs: r.slowestMs,
    })),
    gpu: gpu.map((r) => ({
      at: at(r, gpuStepMs),
      utilPct: r.utilPct,
      vramUsedMb: r.vramUsedMb,
      vramTotalMb: r.vramTotalMb,
      tempC: r.tempC,
      powerW: r.powerW,
    })),
  };
}
