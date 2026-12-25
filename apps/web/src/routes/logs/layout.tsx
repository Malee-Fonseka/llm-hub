import { NavLink, Outlet } from "react-router";
import { Button } from "@/components/ui/button";
import { useRefreshLogs } from "@/hooks/use-logs";

const TABS = [
  { to: "/logs", label: "Requests" },
  { to: "/logs/security", label: "Security" },
  { to: "/logs/changes", label: "Changes" },
  { to: "/logs/pc", label: "PC" },
] as const;

/** Every tab has an address of its own. */
export function LogsLayout() {
  const refresh = useRefreshLogs();
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">Logs</h1>
        <Button variant="outline" size="sm" onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>
      <nav aria-label="Logs" className="flex flex-wrap gap-1 border-b">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end
            className={({ isActive }) =>
              `-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${
                isActive
                  ? "border-foreground font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
