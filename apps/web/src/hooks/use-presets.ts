import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CHATS } from "@/hooks/use-chat";
import { presetsApi } from "@/lib/presets-api";

const PRESETS = ["presets"] as const;

export const usePresets = () =>
  useQuery({ queryKey: PRESETS, queryFn: ({ signal }) => presetsApi.list(signal) });

export function useSavePreset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: presetsApi.save,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PRESETS }),
  });
}

/** Chats that used it have no preset afterwards, so they are read again too. */
export function useDeletePreset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: presetsApi.remove,
    onSuccess: () =>
      Promise.all([PRESETS, CHATS].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
}
