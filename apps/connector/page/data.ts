import type { Charts } from "../src/history/charts.js";

// From the numbers of `/history` to what a chart shows. Pure functions.

export interface Series {
  readonly name: string;
  readonly color: string;
}

const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"];
export const OTHER: Series = { name: "Other models", color: "var(--other)" };

/** A model keeps its colour while the page is open, also when another period changes the order. */
export class ModelColors {
  private slots: (string | undefined)[] = COLORS.map(() => undefined);

  /** `models`: at most one for each colour. */
  assign(models: readonly string[]): Series[] {
    this.slots = this.slots.map((name) =>
      name !== undefined && models.includes(name) ? name : undefined,
    );
    for (const model of models) {
      if (this.slots.includes(model)) continue;
      this.slots[this.slots.indexOf(undefined)] = model;
    }
    return this.slots.flatMap((name, i) =>
      name === undefined ? [] : [{ name, color: COLORS[i] ?? OTHER.color }],
    );
  }
}

export const stepsOf = ({ from, to }: Charts, ms: number): number[] =>
  Array.from({ length: Math.round((to - from) / ms) }, (_, i) => from + i * ms);

export interface TokenBars {
  readonly series: readonly Series[];
  /** For each step the tokens of each series, in the same order. */
  readonly steps: readonly { readonly at: number; readonly parts: readonly number[] }[];
  readonly max: number;
}

/** The three models with the most tokens, and the rest as one. */
export function tokenBars(charts: Charts, colors: ModelColors): TokenBars {
  const totals = new Map<string, number>();
  for (const { model, promptTokens, completionTokens } of charts.tokens) {
    totals.set(model, (totals.get(model) ?? 0) + promptTokens + completionTokens);
  }
  const ranked = [...totals].filter(([, n]) => n > 0).sort(([, a], [, b]) => b - a);
  const named = colors.assign(ranked.slice(0, COLORS.length).map(([model]) => model));
  const series = ranked.length > COLORS.length ? [...named, OTHER] : named;
  const steps = stepsOf(charts, charts.stepMs).map((at) => ({ at, parts: series.map(() => 0) }));
  const byStart = new Map(steps.map((step) => [step.at, step.parts]));
  for (const { at, model, promptTokens, completionTokens } of charts.tokens) {
    const parts = byStart.get(at);
    const index = named.findIndex(({ name }) => name === model);
    const place = index === -1 ? named.length : index;
    if (parts?.[place] !== undefined) parts[place] += promptTokens + completionTokens;
  }
  const max = Math.max(0, ...steps.map(({ parts }) => parts.reduce((sum, n) => sum + n, 0)));
  return { series, steps, max };
}

/** Round numbers for the scale: 0, and up to four more, the last one at or above `max`. */
export function ticks(max: number): number[] {
  const rough = Math.max(max, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(
    1,
    [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? 10 * power,
  );
  const whole = Math.ceil(step); // no 2.5 tokens
  return Array.from({ length: Math.ceil(max / whole) + 1 || 1 }, (_, i) => i * whole);
}

/** Runs of steps that follow each other: a line must not cross a gap. */
export function runs(values: readonly (number | null)[]): { from: number; values: number[] }[] {
  const found: { from: number; values: number[] }[] = [];
  let open: { from: number; values: number[] } | undefined;
  values.forEach((value, i) => {
    if (value === null) {
      open = undefined;
      return;
    }
    if (open === undefined) {
      open = { from: i, values: [] };
      found.push(open);
    }
    open.values.push(value);
  });
  return found;
}
