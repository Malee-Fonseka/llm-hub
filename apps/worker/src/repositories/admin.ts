import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { adminUser } from "../db/schema.js";
import { AppError } from "../errors.js";
import type { AdminStore } from "../services/ports.js";

export type AdminUser = typeof adminUser.$inferSelect;

export interface NewAdmin {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly now: number;
}

export const adminExistsError = (): AppError =>
  new AppError({ code: "conflict", httpStatus: 409, message: "An admin user already exists" });

/** The single owner account (DATA_MODEL `admin_user`). */
export class AdminRepository implements AdminStore {
  constructor(private readonly db: Db) {}

  /**
   * Creates the admin unless one exists, in one statement (`INSERT … SELECT … WHERE NOT EXISTS`),
   * so two parallel calls cannot both succeed. Throws `conflict` when an admin already exists.
   */
  async create(admin: NewAdmin): Promise<AdminUser> {
    const rows = await this.db
      .insert(adminUser)
      .select(
        this.db
          .select({
            id: sql<string>`${admin.id}`.as("id"),
            username: sql<string>`${admin.username}`.as("username"),
            passwordHash: sql<string>`${admin.passwordHash}`.as("password_hash"),
            totpSecretEnc: sql<null>`NULL`.as("totp_secret_enc"),
            totpEnabled: sql<number>`0`.as("totp_enabled"),
            totpLastCounter: sql<null>`NULL`.as("totp_last_counter"),
            createdAt: sql<number>`${admin.now}`.as("created_at"),
            updatedAt: sql<number>`${admin.now}`.as("updated_at"),
          })
          .from(sql`(SELECT 1)`)
          .where(sql`NOT EXISTS (SELECT 1 FROM ${adminUser})`),
      )
      .returning();
    const created = rows[0];
    if (created === undefined) throw adminExistsError();
    return created;
  }

  /** The admin, if created. */
  async get(): Promise<AdminUser | undefined> {
    return this.db.select().from(adminUser).limit(1).get();
  }

  async findById(id: string): Promise<AdminUser | undefined> {
    return this.db.select().from(adminUser).where(eq(adminUser.id, id)).get();
  }

  async findByUsername(username: string): Promise<AdminUser | undefined> {
    return this.db.select().from(adminUser).where(eq(adminUser.username, username)).get();
  }

  async replacePasswordHash(id: string, from: string, to: string, now: number): Promise<boolean> {
    const rows = await this.db
      .update(adminUser)
      .set({ passwordHash: to, updatedAt: now })
      .where(and(eq(adminUser.id, id), eq(adminUser.passwordHash, from)))
      .returning({ id: adminUser.id });
    return rows.length === 1;
  }

  /** Stores a pending TOTP secret (enrollment not yet confirmed), only while TOTP is off. */
  async setTotpSecret(id: string, totpSecretEnc: string, now: number): Promise<boolean> {
    const rows = await this.db
      .update(adminUser)
      .set({ totpSecretEnc, totpLastCounter: null, updatedAt: now })
      .where(and(eq(adminUser.id, id), eq(adminUser.totpEnabled, false)))
      .returning({ id: adminUser.id });
    return rows.length === 1;
  }

  /** Turns TOTP on for the secret that was confirmed, unless another setup came in between. */
  async enableTotp(
    id: string,
    totpSecretEnc: string,
    counter: number,
    now: number,
  ): Promise<boolean> {
    const rows = await this.db
      .update(adminUser)
      .set({ totpEnabled: true, totpLastCounter: counter, updatedAt: now })
      .where(
        and(
          eq(adminUser.id, id),
          eq(adminUser.totpEnabled, false),
          eq(adminUser.totpSecretEnc, totpSecretEnc),
        ),
      )
      .returning({ id: adminUser.id });
    return rows.length === 1;
  }

  /**
   * Records a used TOTP counter only if it is newer than the last one, in one statement.
   * False means the code was already used (replay) or an older one.
   */
  async advanceTotpCounter(id: string, counter: number, now: number): Promise<boolean> {
    const rows = await this.db
      .update(adminUser)
      .set({ totpLastCounter: counter, updatedAt: now })
      .where(
        sql`${adminUser.id} = ${id} AND (${adminUser.totpLastCounter} IS NULL OR ${adminUser.totpLastCounter} < ${counter})`,
      )
      .returning({ id: adminUser.id });
    return rows.length === 1;
  }
}
