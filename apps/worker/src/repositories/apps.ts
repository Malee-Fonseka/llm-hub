import { and, asc, eq, gt, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { apiKeys, applications, keyUsageMonthly } from "../db/schema.js";
import type { AppRecord, AppStore, AppSummary } from "../services/ports.js";

/** Not revoked and not expired. */
const isActive = (now: number) =>
  and(isNull(apiKeys.revokedAt), or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)));

/** Registered API clients (DATA_MODEL `applications`). */
export class ApplicationRepository implements AppStore {
  constructor(private readonly db: Db) {}

  /** Applications with their key figures: one GROUP BY, not a query per application. */
  private summaries(now: number) {
    return this.db
      .select({
        id: applications.id,
        name: applications.name,
        description: applications.description,
        createdAt: applications.createdAt,
        updatedAt: applications.updatedAt,
        keyCount: sql<number>`count(${apiKeys.id})`,
        activeKeyCount: sql<number>`count(CASE WHEN ${isActive(now)} THEN ${apiKeys.id} END)`,
        lastUsedAt: sql<number | null>`max(${apiKeys.lastUsedAt})`,
      })
      .from(applications)
      .leftJoin(apiKeys, eq(apiKeys.appId, applications.id))
      .groupBy(applications.id)
      .$dynamic();
  }

  async list(now: number): Promise<AppSummary[]> {
    return this.summaries(now).orderBy(asc(applications.name));
  }

  async find(id: string, now: number): Promise<AppSummary | undefined> {
    const [row] = await this.summaries(now).where(eq(applications.id, id));
    return row;
  }

  async create(app: AppRecord): Promise<boolean> {
    const rows = await this.db
      .insert(applications)
      .values(app)
      .onConflictDoNothing({ target: applications.name })
      .returning({ id: applications.id });
    return rows.length > 0;
  }

  async nameTaken(name: string, exceptId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.name, name), ne(applications.id, exceptId)));
    return rows.length > 0;
  }

  async update(
    id: string,
    patch: { name?: string | undefined; description?: string | null | undefined },
    now: number,
  ): Promise<void> {
    // Drizzle leaves out columns whose value is undefined.
    await this.db
      .update(applications)
      .set({ name: patch.name, description: patch.description, updatedAt: now })
      .where(eq(applications.id, id));
  }

  async delete(id: string, now: number): Promise<boolean> {
    const keys = this.db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.appId, id));
    // One transaction, and each step checks again: a key that became active meanwhile keeps everything.
    const noActiveKey = notExists(
      this.db
        .select({ id: apiKeys.id })
        .from(apiKeys)
        .where(and(eq(apiKeys.appId, id), isActive(now))),
    );
    const [, , deleted] = await this.db.batch([
      this.db
        .delete(keyUsageMonthly)
        .where(and(inArray(keyUsageMonthly.apiKeyId, keys), noActiveKey)),
      this.db.delete(apiKeys).where(and(eq(apiKeys.appId, id), noActiveKey)),
      this.db
        .delete(applications)
        .where(and(eq(applications.id, id), noActiveKey))
        .returning({ id: applications.id }),
    ]);
    return deleted.length > 0;
  }
}
