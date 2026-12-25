import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Navigate } from "react-router";
import { destinationFor } from "@/auth/destination";
import { Loading } from "@/components/status";
import { useMe } from "@/hooks/use-me";
import { AppLayout } from "./app-layout";
import { StartFailed } from "./route-error";

/** Guard for every app page: only a session that passed the second factor gets in. */
export function RequireFullSession() {
  const me = useMe();
  const queryClient = useQueryClient();
  const dest = me.isSuccess ? destinationFor(me.data) : undefined;
  const leaving = dest !== undefined && dest !== "app";

  // Logged out or session ended: forget everything cached for it. This runs once the app pages
  // have unmounted, so nothing refetches.
  useEffect(() => {
    if (!leaving) return;
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
    queryClient.getMutationCache().clear();
  }, [leaving, queryClient]);

  if (me.isPending) return <Loading />;
  if (me.isError) return <StartFailed onRetry={() => void me.refetch()} />;
  if (dest !== "app" || me.data === null) {
    return <Navigate to={dest === undefined || dest === "app" ? "/login" : dest} replace />;
  }
  return <AppLayout username={me.data.username} />;
}
