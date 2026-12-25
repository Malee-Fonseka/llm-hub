import { and, count, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { presets } from "../db/schema.js";
import type { PresetChanges, PresetParams, PresetRecord, PresetStore } from "../services/ports.js";
import { parsedJson } from "./json.js";

const paramsSchema = z.object({
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().int().optional(),
  think: z.boolean().optional(),
});

export const presetParams = (value: unknown): PresetParams =>
  parsedJson<PresetParams>(paramsSchema, value, {}, "presets.params");

const record = (row: typeof presets.$inferSelect): PresetRecord => ({
  ...row,
  params: presetParams(row.params),
});

/** Saved settings for chats (DATA_MODEL `presets`). */
export class PresetRepository implements PresetStore {
  constructor(private readonly db: Db) {}

  async list(): Promise<PresetRecord[]> {
    const rows = await this.db
      .select()
      .from(presets)
      .orderBy(sql`lower(${presets.name})`, presets.id);
    return rows.map(record);
  }

  async count(): Promise<number> {
    const [row] = await this.db.select({ n: count() }).from(presets);
    return row?.n ?? 0;
  }

  async create(preset: PresetRecord): Promise<boolean> {
    const rows = await this.db
      .insert(presets)
      .values(preset)
      .onConflictDoNothing({ target: presets.name })
      .returning({ id: presets.id });
    return rows.length > 0;
  }

  async nameTaken(name: string, exceptId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: presets.id })
      .from(presets)
      .where(and(eq(presets.name, name), ne(presets.id, exceptId)));
    return rows.length > 0;
  }

  async update(id: string, changes: PresetChanges, now: number): Promise<PresetRecord | undefined> {
    // Drizzle leaves out columns whose value is undefined.
    const [row] = await this.db
      .update(presets)
      .set({ ...changes, updatedAt: now })
      .where(eq(presets.id, id))
      .returning();
    return row && record(row);
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.db
      .delete(presets)
      .where(eq(presets.id, id))
      .returning({ id: presets.id });
    return rows.length > 0;
  }
}
