import type { Me } from "@/lib/api";

export type AuthStep = "/login" | "/login/enroll" | "/login/verify" | "app";

/** Where a user in this state belongs: the login steps, or the app (`app`). */
export function destinationFor(me: Me | null): AuthStep {
  if (me === null) return "/login";
  if (!me.mfaPassed) return me.totpEnabled ? "/login/verify" : "/login/enroll";
  return "app";
}
