import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { modelAliases } from "../db/schema.js";
import type { AliasRecord, AliasStore } from "../services/ports.js";

/** Stable names that point to a model (DATA_MODEL `model_aliases`). */
export class AliasRepository implements AliasStore {
  constructor(private readonly db: Db) {}

  async list(): Promise<AliasRecord[]> {
    return this.db.select().from(modelAliases).orderBy(asc(modelAliases.alias));
  }

  async set(record: AliasRecord): Promise<void> {
    const { modelName, updatedAt } = record;
    await this.db
      .insert(modelAliases)
      .values(record)
      .onConflictDoUpdate({ target: modelAliases.alias, set: { modelName, updatedAt } });
  }

  async delete(alias: string): Promise<boolean> {
    const rows = await this.db
      .delete(modelAliases)
      .where(eq(modelAliases.alias, alias))
      .returning({ alias: modelAliases.alias });
    return rows.length > 0;
  }
}
