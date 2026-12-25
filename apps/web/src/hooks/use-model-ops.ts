import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { MODELS } from "@/hooks/use-serving";
import { opsApi } from "@/lib/ops-api";

const OPS = ["ops"] as const;

/** Only while an operation is open, and not while the browser tab is hidden. */
export const OPS_POLL_MS = 2_000;

/** The operations of the last 24 hours. When one ends, the list of models is read again. */
export function useModelOps() {
  const queryClient = useQueryClient();
  const ops = useQuery({
    queryKey: OPS,
    queryFn: ({ signal }) => opsApi.list(signal),
    refetchInterval: ({ state }) =>
      state.data?.some((op) => op.status === "running") === true ? OPS_POLL_MS : false,
  });

  const ended = ops.data
    ?.filter((op) => op.status !== "running")
    .map((op) => op.opId)
    .join();
  const seen = useRef<string>(undefined);
  useEffect(() => {
    // The first answer comes together with the page's first list of models.
    if (ended !== undefined && seen.current !== undefined && ended !== seen.current) {
      void queryClient.invalidateQueries({ queryKey: MODELS });
    }
    seen.current = ended;
  }, [ended, queryClient]);

  return ops;
}

/** Starts or cancels an operation. Done when the list shows it. */
export function useOpMutation<V, T>(mutationFn: (variables: V) => Promise<T>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: OPS }),
  });
}
