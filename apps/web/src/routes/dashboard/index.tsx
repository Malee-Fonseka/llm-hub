import { Component, lazy, Suspense, type ReactNode } from "react";
import { Loading } from "@/components/status";
import { ReloadMessage } from "@/routes/route-error";
import { NodeCard } from "./node-card";
import { Today } from "./today";

const UsageChart = lazy(() => import("./usage-chart"));

export function DashboardPage() {
  return (
    <div className="flex flex-col gap-10">
      <h1 className="text-2xl font-semibold">Dashboard</h1>
      <NodeCard />
      <Today />
      <ChartBoundary>
        <Suspense fallback={<Loading />}>
          <UsageChart />
        </Suspense>
      </ChartBoundary>
    </div>
  );
}

/** A chart that cannot be shown must not take the pause switch with it. */
class ChartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? (
      <ReloadMessage>The chart could not be shown. The app may have been updated.</ReloadMessage>
    ) : (
      this.props.children
    );
  }
}
