import type { AuditCategory } from "./audit-actions.js";
import { readPage, type Page } from "./paging.js";
import type { AuditReader, AuditRow, PageCursor } from "./ports.js";

/** The audit trail for the owner, newest first (API.md "Usage & logs"). */
export class AuditService {
  constructor(private readonly store: AuditReader) {}

  list(limit: number, after?: PageCursor, category?: AuditCategory): Promise<Page<AuditRow>> {
    return readPage(limit, (n) => this.store.list(n, after, category));
  }
}
