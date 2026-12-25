import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { lastDays, utcOffsetAt } from "@/lib/dashboard";
import { logsApi, type AuditCategory } from "@/lib/logs-api";
import type { LogFilters } from "@/lib/logs";

const LOGS = ["logs"] as const;

const PAGED = {
  initialPageParam: undefined as string | undefined,
  getNextPageParam: ({ nextCursor }: { nextCursor: string | null }) => nextCursor ?? undefined,
};

/** Other filters are another query, so a changed filter starts at the newest request again. */
export const useRequestLog = ({ days, app, model, status, source }: LogFilters) =>
  useInfiniteQuery({
    ...PAGED,
    queryKey: [...LOGS, "requests", { days, app, model, status, source }],
    queryFn: ({ pageParam, signal }) => {
      const now = Date.now();
      const { from, to } = lastDays(days, now, utcOffsetAt(now));
      return logsApi.requests({ from, to, appId: app, model, status, source }, pageParam, signal);
    },
  });

export const useAuditLog = (category: AuditCategory) =>
  useInfiniteQuery({
    ...PAGED,
    queryKey: [...LOGS, "audit", category],
    queryFn: ({ pageParam, signal }) => logsApi.audit(category, pageParam, signal),
  });

/** Starts the log on the page again with its newest entries. Reading all loaded pages would cost more. */
export function useRefreshLogs() {
  const queryClient = useQueryClient();
  return () => queryClient.resetQueries({ queryKey: LOGS, type: "active" });
}
