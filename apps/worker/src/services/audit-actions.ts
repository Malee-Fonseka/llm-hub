// The kinds of audit events. An action is `<kind>.<what>`, and the kind decides the category, so a
// category needs no column of its own. Code can only write actions of a kind in this table.

const KINDS = {
  /** Logins, codes, passwords and sessions. */
  security: ["auth"],
  /** What the owner changed. */
  changes: ["app", "key", "model", "alias"],
  /** The connection to the PC, and pausing it. */
  pc: ["node"],
} as const;

export type AuditCategory = keyof typeof KINDS;
export type AuditAction = `${(typeof KINDS)[AuditCategory][number]}.${string}`;

export const AUDIT_CATEGORIES = Object.keys(KINDS) as [AuditCategory, ...AuditCategory[]];

export const kindsOf = (category: AuditCategory): readonly string[] => KINDS[category];
