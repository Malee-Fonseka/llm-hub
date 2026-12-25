import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { appsApi, keysApi, modelsApi, type ModelList, type ModelSettings } from "@/lib/serving-api";

// Queries for applications, keys, models and aliases. `["apps"]` is the prefix of everything that
// changes with an application or one of its keys.

const APPS = ["apps"] as const;
export const MODELS = ["models"] as const;
const ALIASES = ["aliases"] as const;

export const useApps = () =>
  useQuery({ queryKey: APPS, queryFn: ({ signal }) => appsApi.list(signal) });

export const useApp = (id: string) =>
  useQuery({ queryKey: [...APPS, id], queryFn: ({ signal }) => appsApi.get(id, signal) });

export const useKeys = (appId: string) =>
  useQuery({
    queryKey: [...APPS, appId, "keys"],
    queryFn: ({ signal }) => keysApi.list(appId, signal),
  });

export const useModels = () =>
  useQuery({ queryKey: MODELS, queryFn: ({ signal }) => modelsApi.list(signal) });

export const useAliases = () =>
  useQuery({ queryKey: ALIASES, queryFn: ({ signal }) => modelsApi.aliases(signal) });

/** Reads only the list again: the deleted application's own queries would answer 404. */
export function useDeleteApp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: appsApi.delete,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: APPS, exact: true }),
  });
}

/** A change to an application or key; the lists are read again afterwards. */
export function useAppMutation<V, T>(mutationFn: (variables: V) => Promise<T>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: APPS }),
  });
}

export function useAliasMutation<V, T>(mutationFn: (variables: V) => Promise<T>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ALIASES }),
  });
}

/** Updates the cached row from the answer: reading the list again would sync with the PC. */
export function useUpdateModel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, settings }: { name: string; settings: ModelSettings }) =>
      modelsApi.update(name, settings),
    onSuccess: (stored) => {
      queryClient.setQueryData<ModelList>(MODELS, (list) =>
        list === undefined
          ? list
          : {
              ...list,
              items: list.items.map((m) => (m.name === stored.name ? { ...m, ...stored } : m)),
            },
      );
    },
  });
}
