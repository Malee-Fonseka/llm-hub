import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { nodeApi, usageApi } from "@/lib/dashboard-api";
import { lastDays, utcOffsetAt } from "@/lib/dashboard";

// Queries of the dashboard. Polling stops while the browser tab is hidden (TanStack Query's
// default): every poll of the PC's state keeps NodeHub awake, and its running time is limited.

const NODE = ["node"] as const;

export const useNode = (refetchInterval = 10_000) =>
  useQuery({
    queryKey: NODE,
    queryFn: ({ signal }) => nodeApi.status(signal),
    refetchInterval,
  });

export function usePauseSwitch(action: "pause" | "resume") {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: nodeApi[action],
    // A poll that is already on its way would bring back the old state.
    onMutate: () => queryClient.cancelQueries({ queryKey: NODE }),
    onSuccess: (status) => {
      queryClient.setQueryData(NODE, status);
    },
  });
}

/** The days are worked out at each request, so the numbers start again at midnight. */
const period = (days: number) => {
  const now = Date.now();
  return lastDays(days, now, utcOffsetAt(now));
};

export const useToday = () =>
  useQuery({
    queryKey: ["today"],
    queryFn: ({ signal }) => usageApi.summary({ ...period(1), groupBy: "day" }, signal),
    refetchInterval: 60_000,
  });

// No polling: each reads every request of its period (DATA_MODEL "request_logs").
export const useUsageBy = (groupBy: "day" | "model", days: number) =>
  useQuery({
    staleTime: 60_000,
    queryKey: ["usage", groupBy, days],
    queryFn: ({ signal }) => usageApi.summary({ ...period(days), groupBy }, signal),
  });
