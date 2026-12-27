import { ticks, type Series } from "./data.js";
import { h, show, svg } from "./dom.js";

export const HEIGHT = 220;
const TOP = 8;
const BOTTOM = HEIGHT - 24;
const LEFT = 52;
const RIGHT = 8;
/** Room that a label below the chart needs. */
const LABEL_GAP = 64;
/** Without layout, as in the tests. */
const DEFAULT_WIDTH = 640;

export interface Scale {
  /** The middle of a step. */
  readonly x: (step: number) => number;
  readonly y: (value: number) => number;
  /** The width of a step. */
  readonly band: number;
  readonly bottom: number;
}

export interface PlotData {
  /** For screen readers. The numbers themselves are in the table below. */
  readonly label: string;
  readonly count: number;
  readonly max: number;
  readonly formatValue: (value: number) => string;
  /** The text below a step, or undefined where none should be. */
  readonly stepLabel: (step: number) => string | undefined;
  readonly draw: (scale: Scale) => SVGElement[];
  readonly title: (step: number) => string;
  readonly values: (step: number) => readonly (Series & { readonly value: string })[];
}

/** The frame that all three charts share: scale, labels, and the values of the step at the pointer. */
export class Plot {
  readonly element = h("div", { class: "plot" });
  private readonly drawing = h("div");
  private readonly tip = h("div", { class: "tip", "aria-live": "polite" });
  private data: PlotData | undefined;
  private width = DEFAULT_WIDTH;
  private marker: SVGElement | undefined;
  private step: number | undefined;

  constructor() {
    this.element.append(this.drawing, this.tip);
    if (typeof ResizeObserver === "undefined") return;
    new ResizeObserver(([entry]) => {
      const width = Math.round(entry?.contentRect.width ?? 0);
      if (width === 0 || width === this.width) return;
      this.width = width;
      this.draw();
    }).observe(this.element);
  }

  show(data: PlotData): void {
    this.data = data;
    this.draw();
  }

  private get band(): number {
    return (this.width - LEFT - RIGHT) / (this.data?.count ?? 1);
  }
  private readonly x = (step: number): number => LEFT + (step + 0.5) * this.band;

  private draw(): void {
    const { data, width, band, x } = this;
    if (data === undefined) return;
    const scale = ticks(data.max);
    const top = Math.max(1, scale.at(-1) ?? 1);
    const y = (value: number) => BOTTOM - (value / top) * (BOTTOM - TOP);
    const labels: SVGElement[] = [];
    let free = 0;
    for (let i = 0; i < data.count; i++) {
      const text = data.stepLabel(i);
      if (text === undefined || x(i) < free || x(i) > width - RIGHT - 16) continue;
      labels.push(svg("text", { x: x(i), y: HEIGHT - 6, "text-anchor": "middle" }, text));
      free = x(i) + LABEL_GAP;
    }
    this.marker = svg("g");
    const chart = svg(
      "svg",
      { width, height: HEIGHT, role: "img", "aria-label": data.label, tabindex: 0 },
      this.marker,
      ...scale.flatMap((value) => [
        svg("line", { class: "grid", x1: LEFT, x2: width - RIGHT, y1: y(value), y2: y(value) }),
        svg(
          "text",
          { x: LEFT - 8, y: y(value) + 4, "text-anchor": "end" },
          data.formatValue(value),
        ),
      ]),
      ...labels,
      ...data.draw({ x, y, band, bottom: BOTTOM }),
    );
    chart.addEventListener("pointermove", (event) => {
      this.point((event.clientX - chart.getBoundingClientRect().left - LEFT) / band);
    });
    chart.addEventListener("pointerdown", (event) => {
      this.point((event.clientX - chart.getBoundingClientRect().left - LEFT) / band);
    });
    chart.addEventListener("pointerleave", () => {
      this.point(undefined);
    });
    chart.addEventListener("focus", () => {
      if (chart.matches(":focus-visible")) this.point(this.step ?? data.count - 1);
    });
    chart.addEventListener("blur", () => {
      this.point(undefined);
    });
    chart.addEventListener("keydown", (event) => {
      const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (event.key === "Escape") this.point(undefined);
      if (by === undefined) return;
      event.preventDefault();
      this.point((this.step ?? data.count - 1) + by);
    });
    const focused = this.drawing.contains(document.activeElement);
    this.drawing.replaceChildren(chart);
    if (focused) chart.focus();
    this.point(this.step);
  }

  /** Shows the values of a step next to it. */
  private point(at: number | undefined): void {
    const { data, marker, width, x } = this;
    if (data === undefined || marker === undefined) return;
    if (at === undefined || Number.isNaN(at)) {
      this.step = undefined;
      show(marker);
      show(this.tip);
      return;
    }
    const step = Math.min(data.count - 1, Math.max(0, Math.floor(at)));
    this.step = step;
    const size = Math.max(1, this.band);
    show(
      marker,
      svg("rect", {
        class: "band",
        x: x(step) - size / 2,
        y: TOP,
        width: size,
        height: BOTTOM - TOP,
      }),
    );
    const values = data.values(step);
    show(
      this.tip,
      h("p", { class: "quiet" }, data.title(step)),
      values.length === 0
        ? h("p", {}, "Nothing")
        : h(
            "ul",
            {},
            ...values.map(({ name, color, value }) =>
              h(
                "li",
                {},
                h("span", { class: "key", style: `background: ${color}` }),
                h("strong", {}, value),
                h("span", { class: "quiet" }, name),
              ),
            ),
          ),
    );
    // On the side with more room, so that it does not cover the step.
    const right = x(step) < width / 2;
    this.tip.style.left = right ? `${String(x(step) + size / 2 + 8)}px` : "auto";
    this.tip.style.right = right ? "auto" : `${String(width - x(step) + size / 2 + 8)}px`;
  }
}
