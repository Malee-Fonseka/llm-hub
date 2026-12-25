import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";

const ME_KEY = ["auth", "me"];

/**
 * One QueryClient for the app (TanStack Query holds all server state, CLAUDE.md "Frontend").
 * A 401 `unauthenticated` from any call means the session ended: the cached user becomes `null`,
 * so the guards send the user to /login.
 */
export function createQueryClient(options: { retry?: boolean } = {}): QueryClient {
  const onError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401 && error.code === "unauthenticated") {
      client.setQueryData(ME_KEY, null);
    }
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        retry: options.retry === false ? false : 1,
        refetchOnWindowFocus: false,
      },
    },
  });
  return client;
}
