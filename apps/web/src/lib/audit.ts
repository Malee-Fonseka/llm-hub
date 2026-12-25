import { NONE } from "@/lib/dashboard";
import { appLabel, type AppNames } from "@/lib/logs";
import type { AuditEntry } from "@/lib/logs-api";

// The texts of the audit log: security, changes and the PC. Pure functions.

const ACTIONS: Readonly<Record<string, string>> = {
  "auth.login": "Password accepted",
  "auth.login_failed": "Login failed",
  "auth.totp_verified": "Logged in with a code",
  "auth.recovery_code_used": "Logged in with a recovery code",
  "auth.totp_failed": "Wrong code",
  "auth.totp_enroll_started": "Authenticator setup started",
  "auth.totp_enrolled": "Authenticator set up",
  "auth.logout": "Logged out",
  "auth.password_changed": "Password changed",
  "auth.password_change_failed": "Password change failed",
  "auth.sessions_revoked": "Other sessions signed out",
  "app.create": "Application created",
  "app.update": "Application changed",
  "app.archive": "Application archived", // until version 2
  "app.delete": "Application deleted",
  "key.create": "API key created",
  "key.update": "API key changed",
  "key.revoke": "API key revoked",
  "model.update": "Model changed",
  "model.pull": "Model download started",
  "model.delete": "Model deletion started",
  "model.unload": "Model unload started",
  "alias.set": "Alias set",
  "alias.delete": "Alias deleted",
  "node.connected": "PC connected",
  "node.replaced": "PC connection replaced",
  "node.disconnected": "PC disconnected",
  "node.pause": "PC paused",
  "node.resume": "PC resumed",
};

/** An action that is not known here (from a newer version) shows as it is stored. */
export const actionLabel = (action: string): string => ACTIONS[action] ?? action;

/** Someone did not get in: these stand out in the list. */
export const isFailure = (action: string): boolean => action.endsWith("_failed");

/** What the action was about, with the application's name where it is known. */
export function auditTarget(
  { targetType, targetId, details }: AuditEntry,
  names: AppNames,
): string | null {
  if (targetId === null || targetType === "admin") return null; // there is one admin
  if (targetType === "app") {
    // `app.delete` keeps the name.
    return typeof details?.name === "string" ? details.name : appLabel(names, targetId);
  }
  if (targetType === "api_key") {
    const keyId = typeof details?.keyId === "string" ? details.keyId : targetId;
    return typeof details?.appId === "string"
      ? `${keyId} (${appLabel(names, details.appId)})`
      : keyId;
  }
  return targetId;
}

/** Names for the entries of `details`. One that is not known here shows as it is stored. */
const FACTS: Readonly<Record<string, string>> = {
  // Security
  userKnown: "Username exists",
  stage: "Step",
  method: "Method",
  rehashed: "Password stored anew",
  revokedSessions: "Sessions signed out",
  // Changes
  name: "Name",
  keys: "API keys deleted",
  keysRevoked: "API keys revoked",
  fields: "Changed",
  keyId: "Key ID",
  appId: "Application",
  opId: "Operation",
  model: "Model",
  exposed: "Exposed",
  displayName: "Display name",
  contextLength: "Context length",
  maxOutputTokens: "Longest answer",
  defaultParams: "Default settings",
  systemPrompt: "System prompt",
  // The PC
  connectionId: "Connection",
  protocolVersion: "Protocol version",
  code: "Close code",
  wasClean: "Closed properly",
  hadHello: "Was ready",
};

/** Why the PC's connection ended (CONNECTOR_PROTOCOL.md "Close codes"). */
const CLOSE_REASONS: Readonly<Record<string, string>> = {
  1000: "Closed normally",
  1001: "The PC or the server was shutting down",
  1005: "Closed without a reason",
  1006: "The connection was lost",
  4000: "Replaced by a newer connection",
  4400: "Sent something that was not understood",
  4408: "Did not introduce itself in time",
  4413: "Sent a message that was too large",
};

const factText = (value: string | number | boolean | null): string => {
  if (value === null) return NONE;
  return typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
};

/** Everything stored about an event besides its time, target and address, as label and text. */
export function auditFacts(
  { action, details }: Pick<AuditEntry, "action" | "details">,
  names: AppNames,
): (readonly [label: string, text: string])[] {
  const reason = action === "node.disconnected" ? CLOSE_REASONS[String(details?.code)] : undefined;
  return [
    ...(reason === undefined ? [] : [["Reason", reason] as const]),
    ...Object.entries(details ?? {}).map(
      ([name, value]) =>
        [
          FACTS[name] ?? name,
          name === "appId" && typeof value === "string" ? appLabel(names, value) : factText(value),
        ] as const,
    ),
  ];
}
