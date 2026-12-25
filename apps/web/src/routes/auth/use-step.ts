import { destinationFor, type AuthStep } from "@/auth/destination";
import { useMe } from "@/hooks/use-me";

/**
 * For a login step page: what to render. `redirect` names where the user belongs instead
 * (`/` for the app). `hold` keeps the page even when the user moved on (recovery codes).
 */
export function useStep(step: AuthStep, hold = false) {
  const me = useMe();
  if (me.isPending) return { state: "loading" as const, me };
  if (me.isError) return { state: "error" as const, me };
  const dest = destinationFor(me.data);
  if (dest !== step && !hold)
    return { state: "redirect" as const, to: dest === "app" ? "/" : dest, me };
  return { state: "show" as const, me, user: me.data };
}
