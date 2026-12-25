import { Circle } from "lucide-react";
import type { ReactNode } from "react";

// Looks of a Recharts chart. Colours are theme variables (index.css `--chart-*`).

export const CHART_HEIGHT = 220;
export const MARGIN = { top: 8, right: 8, bottom: 0, left: 0 };
export const GRID = { stroke: "var(--border)", vertical: false };
export const AXIS = {
  stroke: "var(--border)",
  tick: { fill: "var(--muted-foreground)", fontSize: 12 },
  tickLine: false,
  minTickGap: 24,
};
/** A gap in the card's colour between the parts of a stacked bar. */
export const BAR = {
  maxBarSize: 24,
  stroke: "var(--card)",
  strokeWidth: 1,
  isAnimationActive: false,
};

export interface Series {
  readonly name: string;
  readonly color: string;
}

export function Legend({ series }: { series: readonly Series[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {series.map(({ name, color }) => (
        <li key={name} className="flex items-center gap-1.5">
          <Dot color={color} />
          {name}
        </li>
      ))}
    </ul>
  );
}

const Dot = ({ color }: { color: string }) => (
  <Circle aria-hidden className="size-2.5 shrink-0" fill={color} stroke="none" />
);

/** The box at the pointer: a title and one line per series. */
export function TooltipBox({
  title,
  lines,
}: {
  title: ReactNode;
  lines: readonly (Series & { readonly value: string })[];
}) {
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
      <p className="font-medium">{title}</p>
      {lines.map(({ name, color, value }) => (
        <p key={name} className="flex items-center gap-1.5">
          <Dot color={color} />
          <span className="text-muted-foreground">{name}</span>
          <span className="ml-auto pl-4 tabular-nums">{value}</span>
        </p>
      ))}
    </div>
  );
}
