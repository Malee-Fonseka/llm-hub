import { v7 as uuidv7 } from "uuid";
import {
  buildAdminInsertSql,
  generatePassword,
  validatePassword,
  validateUsername,
} from "../src/lib/admin-bootstrap.js";
import { hashPassword } from "../src/lib/password.js";
import type { Input } from "./input.js";

// The questions of `pnpm admin:create` and of the container's `admin-create` (SECURITY §2 "Bootstrap").

export interface AdminAnswers {
  readonly username: string;
  readonly password: string;
  readonly generated: boolean;
}

/** Throws, with a message for the person, when an answer cannot be used. A terminal gets more tries for the password. */
export async function askForAdmin(input: Input): Promise<AdminAnswers> {
  const username = (await input.line("Username: ")).trim();
  const problem = validateUsername(username);
  if (problem !== undefined) throw new Error(`username: ${problem}`);
  return { username, ...(await askPassword(input)) };
}

async function askPassword(input: Input): Promise<Pick<AdminAnswers, "password" | "generated">> {
  for (;;) {
    const password = await input.secret("Password (empty = generate one): ");
    if (password === "") return { password: generatePassword(), generated: true };
    const problem = validatePassword(password);
    if (problem !== undefined) {
      if (!input.interactive) throw new Error(`password: ${problem}`);
      process.stderr.write(`Password: ${problem}.\n`);
      continue;
    }
    if (input.interactive && (await input.secret("Repeat password: ")) !== password) {
      process.stderr.write("The passwords do not match.\n");
      continue;
    }
    return { password, generated: false };
  }
}

/** The statement for the new admin; it does nothing when there is one. Holds the hash, never the password. */
export async function adminInsert({ username, password }: AdminAnswers) {
  const id = uuidv7();
  const passwordHash = await hashPassword(password);
  return { id, sql: buildAdminInsertSql({ id, username, passwordHash, now: Date.now() }) };
}

/**
 * Tells that the admin was created. A generated password has to be shown: nobody knows it otherwise, only its hash is
 * stored, and there is no way to reset it. It goes to the terminal only, never through `say`.
 */
export function tellCreated(
  { username, password, generated }: AdminAnswers,
  input: Pick<Input, "show">,
  say: (text: string) => void,
): void {
  say(`Admin "${username}" created. Log in and set up the second factor.`);
  if (!generated) return;
  input.show(`Generated password (shown once, store it in your password manager):\n${password}`);
}
