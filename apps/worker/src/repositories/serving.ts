import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { keyUsageMonthly, modelAliases, models } from "../db/schema.js";
import type { ServedModels, ServingLookup, ServingStore } from "../services/ports.js";
import { toModelRecord } from "./models.js";

const served = and(eq(models.installed, true), eq(models.exposed, true));

/** The reads of a `/v1` request, one D1 round trip each (ARCHITECTURE §2). */
export class ServingRepository implements ServingStore {
  constructor(private readonly db: Db) {}

  async served(): Promise<ServedModels> {
    const [rows, aliases] = await this.db.batch([
      this.db.select().from(models).where(served).orderBy(asc(models.name)),
      this.db
        .select({
          alias: modelAliases.alias,
          modelName: modelAliases.modelName,
          updatedAt: modelAliases.updatedAt,
        })
        .from(modelAliases)
        .innerJoin(models, eq(models.name, modelAliases.modelName))
        .where(served)
        .orderBy(asc(modelAliases.alias)),
    ]);
    return { models: rows.map(toModelRecord), aliases };
  }

  async lookup(
    requested: string,
    usage?: { readonly apiKeyId: string; readonly month: string },
  ): Promise<ServingLookup> {
    const target = this.db
      .select({ name: modelAliases.modelName })
      .from(modelAliases)
      .where(eq(modelAliases.alias, requested));
    const model = this.db
      .select()
      .from(models)
      .where(eq(models.name, sql`coalesce(${target}, ${requested})`));
    if (usage === undefined) {
      const [row] = await model;
      return { model: row && toModelRecord(row), monthTokens: 0 };
    }
    const [rows, used] = await this.db.batch([
      model,
      this.db
        .select({ tokens: keyUsageMonthly.tokens })
        .from(keyUsageMonthly)
        .where(
          and(eq(keyUsageMonthly.apiKeyId, usage.apiKeyId), eq(keyUsageMonthly.month, usage.month)),
        ),
    ]);
    const [row] = rows;
    return { model: row && toModelRecord(row), monthTokens: used[0]?.tokens ?? 0 };
  }
}
