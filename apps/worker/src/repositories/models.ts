import { asc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { models } from "../db/schema.js";
import type {
  ModelDefaultParams,
  ModelRecord,
  ModelSettings,
  ModelStore,
  SyncPlan,
} from "../services/ports.js";
import { parsedJson } from "./json.js";

const defaultParams = z.object({
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  seed: z.number().int().optional(),
  think: z.boolean().optional(),
});
const capabilities = z.array(z.string()).nullable();

export function toModelRecord(row: typeof models.$inferSelect): ModelRecord {
  return {
    ...row,
    defaultParams: parsedJson<ModelDefaultParams>(
      defaultParams,
      row.defaultParams,
      {},
      "models.default_params",
    ),
    capabilities: parsedJson(capabilities, row.capabilities, null, "models.capabilities"),
  };
}

/** `name IN (…)` with one bound parameter: D1 allows 100 per statement. */
const nameIn = (names: readonly string[]): SQL =>
  sql`${models.name} IN (SELECT value FROM json_each(${JSON.stringify(names)}))`;

/** Installed models and the owner's settings for them (DATA_MODEL `models`). */
export class ModelRepository implements ModelStore {
  constructor(private readonly db: Db) {}

  async list(): Promise<ModelRecord[]> {
    return (await this.db.select().from(models).orderBy(asc(models.name))).map(toModelRecord);
  }

  async find(name: string): Promise<ModelRecord | undefined> {
    const [row] = await this.db.select().from(models).where(eq(models.name, name));
    return row === undefined ? undefined : toModelRecord(row);
  }

  async applySync(plan: SyncPlan, now: number, seenAt: number | null): Promise<void> {
    const statements = [
      // Only engine metadata is set on conflict: the owner's settings are never in this list.
      ...plan.upsert.map(({ name, ...metadata }) => {
        const set = {
          ...metadata,
          installed: true,
          updatedAt: now,
          ...(seenAt === null ? {} : { lastSeenAt: seenAt }),
        };
        return this.db
          .insert(models)
          .values({ name, ...set })
          .onConflictDoUpdate({ target: models.name, set });
      }),
      ...(plan.missing.length === 0
        ? []
        : [
            this.db
              .update(models)
              .set({ installed: false, updatedAt: now })
              .where(nameIn(plan.missing)),
          ]),
      ...(plan.seen.length === 0
        ? []
        : [this.db.update(models).set({ lastSeenAt: seenAt }).where(nameIn(plan.seen))]),
    ];
    const [first, ...rest] = statements;
    if (first !== undefined) await this.db.batch([first, ...rest]);
  }

  async update(
    name: string,
    settings: ModelSettings,
    now: number,
  ): Promise<ModelRecord | undefined> {
    const [row] = await this.db
      .update(models)
      .set({ ...settings, updatedAt: now })
      .where(eq(models.name, name))
      .returning();
    return row === undefined ? undefined : toModelRecord(row);
  }
}
