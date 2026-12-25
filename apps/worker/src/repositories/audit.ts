import { and, desc, like, lte, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { auditLog } from "../db/schema.js";
import { log } from "../log.js";
import { kindsOf, type AuditAction, type AuditCategory } from "../services/audit-actions.js";
import type { AuditLog, AuditReader, AuditRow, PageCursor } from "../services/ports.js";
import { olderThan } from "./paging.js";

/** `details` is a flat JSON object of ids, names, codes and counts: never secrets or content. */
export const auditDetails = z.record(
  z.string(),
  z.union([z.string().max(512), z.number(), z.boolean(), z.null()]),
);
export type AuditDetails = z.infer<typeof auditDetails>;

export interface AuditEntry {
  readonly id: string;
  readonly at: number;
  readonly action: AuditAction;
  readonly targetType?: string | undefined;
  readonly targetId?: string | undefined;
  readonly details?: AuditDetails | undefined;
  readonly ip?: string | undefined;
}

/** The audit trail (DATA_MODEL `audit_log`). */
export class AuditRepository implements AuditLog, AuditReader {
  constructor(private readonly db: Db) {}

  async write(entry: AuditEntry): Promise<void> {
    await this.db.insert(auditLog).values({
      id: entry.id,
      at: entry.at,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      details: entry.details === undefined ? null : auditDetails.parse(entry.details),
      ip: entry.ip ?? null,
    });
  }

  async list(limit: number, after?: PageCursor, category?: AuditCategory): Promise<AuditRow[]> {
    const filters = [
      after === undefined ? undefined : olderThan(auditLog.at, auditLog.id, after),
      ...(category === undefined
        ? []
        : [
            or(...kindsOf(category).map((kind) => like(auditLog.action, `${kind}.%`))),
            // Always true. Without a bound on `at`, SQLite may read and sort the whole table instead
            // of following the index and stopping when the page is full.
            lte(auditLog.at, Number.MAX_SAFE_INTEGER),
          ]),
    ];
    const rows = await this.db
      .select()
      .from(auditLog)
      .where(and(...filters))
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(limit);
    return rows.map((row) => {
      if (row.details === null) return { ...row, details: null };
      const details = auditDetails.safeParse(row.details);
      if (!details.success) log("warn", "audit.bad_details", { id: row.id });
      return { ...row, details: details.success ? details.data : null };
    });
  }
}
