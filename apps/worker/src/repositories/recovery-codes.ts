import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { recoveryCodes } from "../db/schema.js";
import type { RecoveryCodeStore } from "../services/ports.js";

/** Single-use TOTP recovery codes (DATA_MODEL `recovery_codes`), stored as SHA-256 only. */
export class RecoveryCodeRepository implements RecoveryCodeStore {
  constructor(private readonly db: Db) {}

  async replaceAll(userId: string, codes: readonly { id: string; codeHash: string }[]) {
    const remove = this.db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    if (codes.length === 0) {
      await remove;
      return;
    }
    await this.db.batch([
      remove,
      this.db
        .insert(recoveryCodes)
        .values(codes.map((c) => ({ id: c.id, userId, codeHash: c.codeHash, usedAt: null }))),
    ]);
  }

  async use(userId: string, codeHash: string, now: number): Promise<boolean> {
    const rows = await this.db
      .update(recoveryCodes)
      .set({ usedAt: now })
      .where(
        and(
          eq(recoveryCodes.userId, userId),
          eq(recoveryCodes.codeHash, codeHash),
          isNull(recoveryCodes.usedAt),
        ),
      )
      .returning({ id: recoveryCodes.id });
    return rows.length > 0;
  }

  /** Unused codes left (for tests and a later settings page). */
  async unusedCount(userId: string): Promise<number> {
    const rows = await this.db
      .select({ id: recoveryCodes.id })
      .from(recoveryCodes)
      .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
    return rows.length;
  }
}
