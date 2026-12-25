import { useQuery, type QueryClient } from "@tanstack/react-query";
import { authApi, type Me } from "@/lib/api";

export const ME_KEY = ["auth", "me"] as const;

/** The logged-in user (`null` when logged out). Drives the route guards. */
export function useMe() {
  return useQuery({
    queryKey: ME_KEY,
    queryFn: ({ signal }) => authApi.me(signal),
    staleTime: 60_000,
  });
}

/** Sets the cached user without a refetch (after login, verify, logout). */
export function setMe(queryClient: QueryClient, me: Me | null): void {
  queryClient.setQueryData(ME_KEY, me);
}
