// Pure helpers for `pnpm admin:create` (SECURITY §2 "Bootstrap"; scripts/admin-create.ts).
// No Node or Workers imports beyond WebCrypto, so they are tested in the normal Worker suite.

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;
export const PASSWORD_MIN = 16;
export const PASSWORD_MAX = 1024;
export const GENERATED_LENGTH = 24;
export const PASSWORD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** An error message, or undefined when valid. */
export function validateUsername(username: string): string | undefined {
  return USERNAME_PATTERN.test(username)
    ? undefined
    : "3-64 characters: letters, digits, '.', '_' or '-'";
}

/** An error message, or undefined when valid. Length counts Unicode code points. */
export function validatePassword(password: string): string | undefined {
  const length = Array.from(password).length; // code points, not UTF-16 units
  if (length < PASSWORD_MIN) return `at least ${String(PASSWORD_MIN)} characters`;
  if (length > PASSWORD_MAX) return `at most ${String(PASSWORD_MAX)} characters`;
  return undefined;
}

/** Random password over PASSWORD_ALPHABET, unbiased (rejection sampling). */
export function generatePassword(length = GENERATED_LENGTH): string {
  const size = PASSWORD_ALPHABET.length;
  const limit = 256 - (256 % size); // bytes ≥ limit would favour the first letters
  let out = "";
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < limit && out.length < length) out += PASSWORD_ALPHABET.charAt(byte % size);
    }
  }
  return out;
}

/** A SQLite string literal: `'` doubled. The one escaping function; NUL is refused. */
export function sqlString(value: string): string {
  if (value.includes("\0")) throw new Error("NUL character in SQL value");
  return `'${value.replaceAll("'", "''")}'`;
}

export interface AdminInsert {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly now: number;
}

/** The single-admin insert: adds the row only when no admin exists (DATA_MODEL `admin_user`). */
export function buildAdminInsertSql({ id, username, passwordHash, now }: AdminInsert): string {
  if (!Number.isSafeInteger(now)) throw new Error("now must be an integer");
  const at = String(now);
  return (
    "INSERT INTO admin_user (id, username, password_hash, totp_secret_enc, totp_enabled, " +
    "totp_last_counter, created_at, updated_at)\n" +
    `SELECT ${sqlString(id)}, ${sqlString(username)}, ${sqlString(passwordHash)}, NULL, 0, NULL, ${at}, ${at}\n` +
    "WHERE NOT EXISTS (SELECT 1 FROM admin_user);\n"
  );
}

/** Reads the admin row's id back after the insert (works for local and remote D1). */
export const ADMIN_ID_QUERY = "SELECT id FROM admin_user LIMIT 1";

/**
 * The admin id from `wrangler d1 execute --command ADMIN_ID_QUERY --json` output
 * (`[{ results: [{ id }], success, meta }]`), or undefined if there is none or the shape is unknown.
 * Comparing it with the id the script generated tells "created" from "already existed": a
 * `--file` run reports no change count.
 */
export function adminIdFrom(output: unknown): string | undefined {
  if (!Array.isArray(output)) return undefined;
  const first: unknown = output[0];
  if (typeof first !== "object" || first === null) return undefined;
  const results = (first as { results?: unknown }).results;
  if (!Array.isArray(results)) return undefined;
  const row: unknown = results[0];
  if (typeof row !== "object" || row === null) return undefined;
  const id = (row as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}
