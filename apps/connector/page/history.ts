import type { Charts, ChartDays } from "../src/history/charts.js";
import { ModelColors, runs, stepsOf, tokenBars, type Series } from "./data.js";
import { h, show, svg } from "./dom.js";
import { Plot, type PlotData, type Scale } from "./plot.js";
import {
  formatCount,
  formatDate,
  formatDay,
  formatDegrees,
  formatPercent,
  formatSeconds,
  formatStep,
  formatTick,
  formatTime,
  NONE,
} from "./text.js";

const PERIODS: readonly { days: ChartDays; label: string }[] = [
  { days: 1, label: "24 hours" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Table {
  readonly head: readonly string[];
  /** How many of the first columns are words; the others are numbers. */
  readonly words: number;
  readonly rows: readonly (readonly string[])[];
}

/** A chart with its title, its legend, and the same numbers as a table. */
class ChartCard {
  readonly element: HTMLElement;
  private readonly plot = new Plot();
  private readonly body = h("div");
  private readonly legend = h("ul", { class: "legend" });
  private readonly table = h("div", { class: "scroll", tabindex: 0, role: "region" });

  constructor(
    title: string,
    description: string,
    private readonly emptyText: string,
  ) {
    this.table.setAttribute("aria-label", title);
    this.element = h(
      "div",
      { class: "card" },
      h("div", {}, h("h3", {}, title), h("p", { class: "quiet" }, description)),
      this.body,
    );
    this.body.append(this.legend, this.plot.element, this.details());
  }

  private details(): HTMLElement {
    return h("details", {}, h("summary", {}, "Show as a table"), this.table);
  }

  update(series: readonly Series[], data: PlotData, table: Table): void {
    if (table.rows.length === 0) {
      this.body.replaceChildren(h("p", { class: "quiet" }, this.emptyText));
      return;
    }
    if (this.legend.parentNode !== this.body) {
      this.body.replaceChildren(this.legend, this.plot.element, this.details());
    }
    show(
      this.legend,
      ...series.map(({ name, color }) =>
        h("li", {}, h("span", { class: "key", style: `background: ${color}` }), name),
      ),
    );
    this.plot.show(data);
    const cell = (tag: "th" | "td", text: string, i: number, extra = {}) =>
      h(tag, { ...(i < table.words ? { class: "text" } : {}), ...extra }, text);
    show(
      this.table,
      h(
        "table",
        {},
        h(
          "thead",
          {},
          h("tr", {}, ...table.head.map((name, i) => cell("th", name, i, { scope: "col" }))),
        ),
        h(
          "tbody",
          {},
          ...table.rows.map((row) => h("tr", {}, ...row.map((text, i) => cell("td", text, i)))),
        ),
      ),
    );
  }
}

export interface HistoryDeps {
  readonly fetch: (url: string) => Promise<Response>;
  readonly now?: () => number;
}

/** The three charts and the switch for their period. */
export class HistoryView {
  readonly element: HTMLElement;
  private readonly notice = h("p", { class: "notice", role: "status" });
  private readonly cards = h("div", { class: "cards" });
  private readonly buttons: readonly HTMLButtonElement[];
  private readonly colors = new ModelColors();
  private readonly tokens = new ChartCard(
    "Tokens by model",
    "Questions and answers together.",
    "No tokens in this period.",
  );
  private readonly firstToken = new ChartCard(
    "Time to the first token",
    "Measured on this PC, without waiting in the cloud's queue.",
    "No answers in this period.",
  );
  private readonly gpu = new ChartCard(
    "Graphics card",
    "The highest values of each step.",
    "No readings in this period.",
  );
  private days: ChartDays = 1;
  private asked = 0;
  loadedAt = -Infinity;

  constructor(private readonly deps: HistoryDeps) {
    this.buttons = PERIODS.map(({ days, label }) => {
      const button = h("button", { type: "button", "aria-pressed": String(days === 1) }, label);
      button.addEventListener("click", () => {
        this.days = days;
        this.buttons.forEach((each, i) => {
          each.setAttribute("aria-pressed", String(PERIODS[i]?.days === days));
        });
        void this.load();
      });
      return button;
    });
    this.element = h(
      "section",
      { "aria-labelledby": "history" },
      h(
        "div",
        { class: "bar" },
        h("h2", { id: "history" }, "History"),
        h("div", { class: "period", role: "group", "aria-label": "Period" }, ...this.buttons),
      ),
      this.notice,
      this.cards,
    );
    show(this.cards, h("p", { class: "quiet" }, "Loading…"));
  }

  /** Until the new numbers are there, the old ones stay. */
  async load(): Promise<void> {
    const asked = ++this.asked;
    const now = (this.deps.now ?? Date.now)();
    const offset = -new Date(now).getTimezoneOffset();
    this.cards.classList.add("loading");
    const answer = await this.read(`/history?days=${String(this.days)}&offset=${String(offset)}`);
    if (asked !== this.asked) return; // another period was chosen meanwhile
    this.cards.classList.remove("loading");
    if (typeof answer === "string") {
      show(this.notice, answer);
      if (this.loadedAt === -Infinity) show(this.cards);
      return;
    }
    this.loadedAt = now;
    show(this.notice);
    if (this.tokens.element.parentNode === null) {
      this.cards.replaceChildren(this.tokens.element, this.firstToken.element, this.gpu.element);
      this.gpu.element.classList.add("wide");
    }
    this.showTokens(answer);
    this.showFirstToken(answer);
    this.showGpu(answer);
  }

  /** The numbers, or what to tell when there are none. */
  private async read(url: string): Promise<Charts | string> {
    try {
      const response = await this.deps.fetch(url);
      // Safe: it is the answer of this page's own connector, of the same version.
      if (response.ok) return (await response.json()) as Charts;
      return response.status === 503
        ? "The connector stores no history, or cannot read it. Its log says why."
        : "The history could not be loaded.";
    } catch {
      return "The history could not be loaded: the connector does not answer.";
    }
  }

  private showTokens(charts: Charts): void {
    const { series, steps, max } = tokenBars(charts, this.colors);
    this.tokens.update(
      series,
      {
        ...this.frame(charts, charts.stepMs),
        label: "Tokens by model, as bars. The numbers are in the table below.",
        max,
        formatValue: formatTick,
        draw: (scale) => steps.flatMap(({ parts }, i) => bar(parts, series, i, scale)),
        values: (i) =>
          series
            .map((each, n) => ({ ...each, count: steps[i]?.parts[n] ?? 0 }))
            .filter(({ count }) => count > 0)
            .map((each) => ({ ...each, value: formatCount(each.count) })),
      },
      {
        head: ["When", "Model", "Requests", "Question", "Answer"],
        words: 2,
        rows: charts.tokens.some((t) => t.promptTokens + t.completionTokens > 0)
          ? charts.tokens.map((t) => [
              formatStep(t.at, charts.stepMs),
              t.model,
              formatCount(t.requests),
              formatCount(t.promptTokens),
              formatCount(t.completionTokens),
            ])
          : [],
      },
    );
  }

  private showFirstToken(charts: Charts): void {
    const typical = { name: "Typical", color: "var(--chart-1)" };
    const slowest = { name: "Slowest", color: "var(--chart-2)" };
    const byStart = new Map(charts.firstToken.map((each) => [each.at, each]));
    const steps = stepsOf(charts, charts.stepMs).map((at) => byStart.get(at));
    this.firstToken.update(
      [typical, slowest],
      {
        ...this.frame(charts, charts.stepMs),
        label: "Time to the first token, typical and slowest. The numbers are in the table below.",
        max: Math.max(0, ...charts.firstToken.map(({ slowestMs }) => slowestMs)),
        formatValue: formatSeconds,
        draw: ({ x, y }) =>
          steps.flatMap((step, i) =>
            step === undefined
              ? []
              : [
                  svg("line", {
                    class: "cross",
                    x1: x(i),
                    x2: x(i),
                    y1: y(step.typicalMs),
                    y2: y(step.slowestMs),
                  }),
                  dot(x(i), y(step.slowestMs), slowest.color),
                  dot(x(i), y(step.typicalMs), typical.color),
                ],
          ),
        values: (i) => {
          const step = steps[i];
          return step === undefined
            ? []
            : [
                { ...typical, value: formatSeconds(step.typicalMs) },
                { ...slowest, value: formatSeconds(step.slowestMs) },
              ];
        },
      },
      {
        head: ["When", "Typical", "Slowest"],
        words: 1,
        rows: charts.firstToken.map((each) => [
          formatStep(each.at, charts.stepMs),
          formatSeconds(each.typicalMs),
          formatSeconds(each.slowestMs),
        ]),
      },
    );
  }

  private showGpu(charts: Charts): void {
    const use = { name: "Use", color: "var(--chart-1)" };
    const memory = { name: "Memory", color: "var(--chart-2)" };
    const share = ({ vramUsedMb, vramTotalMb }: Charts["gpu"][number]) =>
      vramUsedMb === null || vramTotalMb === null || vramTotalMb <= 0
        ? null
        : Math.min(100, (vramUsedMb / vramTotalMb) * 100);
    const byStart = new Map(charts.gpu.map((each) => [each.at, each]));
    const steps = stepsOf(charts, charts.gpuStepMs).map((at) => byStart.get(at));
    const lines = [
      { ...use, values: steps.map((step) => step?.utilPct ?? null) },
      { ...memory, values: steps.map((step) => (step === undefined ? null : share(step))) },
    ];
    const text = (value: number | null, format: (n: number) => string) =>
      value === null ? NONE : format(value);
    this.gpu.update(
      [use, memory],
      {
        ...this.frame(charts, charts.gpuStepMs),
        label:
          "Highest use and memory of the graphics card in percent, as lines. The numbers are in the table below.",
        max: 100,
        formatValue: formatPercent,
        draw: (scale) => lines.flatMap(({ values, color }) => line(values, color, scale)),
        values: (i) =>
          lines.flatMap(({ name, color, values }) => {
            const value = values[i] ?? null;
            return value === null ? [] : [{ name, color, value: formatPercent(value) }];
          }),
      },
      {
        head: ["When", "Use", "Memory", "Temperature", "Power"],
        words: 1,
        rows: charts.gpu.map((each) => [
          formatStep(each.at, charts.gpuStepMs),
          text(each.utilPct, formatPercent),
          text(share(each), formatPercent),
          text(each.tempC, formatDegrees),
          text(each.powerW, (n) => `${String(Math.round(n))} W`),
        ]),
      },
    );
  }

  /** What depends only on the period. */
  private frame(charts: Charts, ms: number): Pick<PlotData, "count" | "stepLabel" | "title"> {
    const steps = stepsOf(charts, ms);
    const at = (i: number) => steps[i] ?? charts.from;
    const { days } = this;
    return {
      count: steps.length,
      title: (i) => formatStep(at(i), ms),
      stepLabel: (i) => {
        if (days === 1) return onTheHour(at(i));
        if (ms >= DAY) return formatDay(at(i));
        const label = formatDate(at(i));
        return i > 0 && label !== formatDate(at(i - 1)) ? label : undefined;
      },
    };
  }
}

/** Every second hour of the viewer's clock. */
function onTheHour(at: number): string | undefined {
  const date = new Date(at);
  return date.getMinutes() === 0 && date.getHours() % 2 === 0 ? formatTime(at) : undefined;
}

/** A stacked bar: gaps between its parts, and only the upper end is round. */
function bar(
  parts: readonly number[],
  series: readonly Series[],
  step: number,
  { x, y, band }: Scale,
): SVGElement[] {
  const width = Math.max(2, Math.min(24, band * 0.7));
  const left = x(step) - width / 2;
  const last = parts.findLastIndex((n) => n > 0);
  let sum = 0;
  return parts.flatMap((n, i) => {
    if (n <= 0) return [];
    const bottom = y(sum);
    sum += n;
    const gap = i === last ? 0 : 2;
    const height = Math.max(1, bottom - y(sum) - gap);
    const r = i === last ? Math.min(4, width / 2, height) : 0;
    const top = bottom - height;
    const fixed = (value: number) => value.toFixed(1);
    const d =
      `M${fixed(left)} ${fixed(bottom)}V${fixed(top + r)}a${fixed(r)} ${fixed(r)} 0 0 1 ${fixed(r)} -${fixed(r)}` +
      `H${fixed(left + width - r)}a${fixed(r)} ${fixed(r)} 0 0 1 ${fixed(r)} ${fixed(r)}V${fixed(bottom)}Z`;
    return [svg("path", { d, style: `fill: ${series[i]?.color ?? "none"}` })];
  });
}

const dot = (cx: number, cy: number, color: string): SVGElement =>
  svg("circle", {
    cx,
    cy,
    r: 5,
    style: `fill: ${color}; stroke: var(--card); stroke-width: 2`,
  });

function line(values: readonly (number | null)[], color: string, { x, y }: Scale): SVGElement[] {
  return runs(values).map(({ from, values: run }) => {
    const [first = 0] = run;
    if (run.length === 1) {
      return svg("circle", { cx: x(from), cy: y(first), r: 2, style: `fill: ${color}` });
    }
    return svg("polyline", {
      points: run.map((v, i) => `${x(from + i).toFixed(1)},${y(v).toFixed(1)}`).join(" "),
      style: `fill: none; stroke: ${color}; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round`,
    });
  });
}
