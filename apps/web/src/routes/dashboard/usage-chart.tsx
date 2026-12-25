import { useState } from "react";
import {
  Bar,
  BarChart,
  BarStack,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { useUsageBy } from "@/hooks/use-dashboard";
import { dayPoints, type DayPoint } from "@/lib/dashboard";
import { formatCount, formatDay } from "@/lib/format";
import { ChartCard } from "./chart-card";
import {
  AXIS,
  BAR,
  CHART_HEIGHT,
  GRID,
  Legend,
  MARGIN,
  TooltipBox,
  type Series,
} from "./chart-parts";
import { PeriodSelect } from "./period-select";

const PERIODS = [
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
] as const;

const compact = new Intl.NumberFormat(undefined, { notation: "compact" });
const formatTick = (n: number) => (n < 10_000 ? formatCount(n) : compact.format(n));

const REQUESTS = [
  { key: "answered", name: "Answered", color: "var(--chart-1)" },
  { key: "failed", name: "Failed", color: "var(--chart-2)" },
  { key: "cancelled", name: "Cancelled", color: "var(--chart-3)" },
] as const satisfies readonly (Series & { key: keyof DayPoint })[];

/**
 * Requests over a number of days, in a script of its own: the chart library is bigger than the rest
 * of the page.
 */
export default function UsageChart() {
  const [days, setDays] = useState(7);
  const byDay = useUsageBy("day", days);
  const daily = { ...byDay, data: byDay.data && dayPoints(byDay.data.buckets) };

  return (
    <section className="flex flex-col gap-4" aria-labelledby="usage">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="usage" className="text-lg font-semibold">
          Usage
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <PeriodSelect label="Usage period" periods={PERIODS} value={days} onChange={setDays} />
          <Button variant="outline" onClick={() => void byDay.refetch()}>
            Refresh chart
          </Button>
        </div>
      </div>
      <ChartCard
        title="Requests per day"
        description="From all sources. The chart does not update by itself."
        query={daily}
        isEmpty={(points) => points.every((p) => p.answered + p.failed + p.cancelled === 0)}
        emptyText="No requests in this period."
        table={(points) => ({
          head: ["Day", ...REQUESTS.map((s) => s.name)],
          rows: points.map((p) => [
            formatDay(p.day),
            ...REQUESTS.map((s) => formatCount(p[s.key])),
          ]),
        })}
      >
        {(points) => <RequestsChart points={points} />}
      </ChartCard>
    </section>
  );
}

function RequestsChart({ points }: { points: readonly DayPoint[] }) {
  return (
    <>
      <Legend series={REQUESTS} />
      <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
        <BarChart data={points} margin={MARGIN}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="day" tickFormatter={formatDay} {...AXIS} />
          <YAxis allowDecimals={false} tickFormatter={formatTick} width={48} {...AXIS} />
          <Tooltip
            cursor={{ fill: "var(--muted)" }}
            isAnimationActive={false}
            content={({ active, label }) => {
              const point = active ? points.find((p) => p.day === label) : undefined;
              return point === undefined ? null : (
                <TooltipBox
                  title={formatDay(point.day)}
                  lines={REQUESTS.map((s) => ({ ...s, value: formatCount(point[s.key]) }))}
                />
              );
            }}
          />
          <BarStack radius={[4, 4, 0, 0]}>
            {REQUESTS.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.name}
                fill={s.color}
                {...BAR}
                strokeWidth={points.length > 31 ? 0 : BAR.strokeWidth} // it would eat up thin bars
              />
            ))}
          </BarStack>
        </BarChart>
      </ResponsiveContainer>
    </>
  );
}
