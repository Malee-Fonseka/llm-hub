// `pnpm admin:create --local|--remote` (SECURITY §2 "Bootstrap"): creates the single admin.
// The password is hashed here with the Worker's own code; only the hash leaves this machine.
// Input: a terminal (password hidden), or piped lines "username\npassword" (e.g. from a password
// manager). Never from command-line arguments, which end up in shell history.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { v7 as uuidv7 } from "uuid";
import {
  ADMIN_ID_QUERY,
  adminIdFrom,
  buildAdminInsertSql,
  generatePassword,
  validatePassword,
  validateUsername,
} from "../src/lib/admin-bootstrap.js";
import { hashPassword } from "../src/lib/password.js";
import { Input } from "./input.js";
import { runWrangler, wranglerOutput } from "./wrangler.js";

const DATABASE = "DB"; // the binding in wrangler.jsonc

function fail(message: string): never {
  console.error(`admin:create: ${message}`);
  process.exit(1);
}

function target(): "--local" | "--remote" {
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a === "--local" || a === "--remote");
  if (flags.length !== 1 || args.length !== 1) {
    fail("usage: pnpm admin:create --local | --remote");
  }
  return flags[0] === "--remote" ? "--remote" : "--local";
}

async function askPassword(input: Input): Promise<{ password: string; generated: boolean }> {
  for (;;) {
    const password = await input.secret("Password (empty = generate one): ");
    if (password === "") return { password: generatePassword(), generated: true };
    const problem = validatePassword(password);
    if (problem !== undefined) {
      if (!input.interactive) fail(`password: ${problem}`);
      console.error(`Password: ${problem}.`);
      continue;
    }
    if (input.interactive && (await input.secret("Repeat password: ")) !== password) {
      console.error("The passwords do not match.");
      continue;
    }
    return { password, generated: false };
  }
}

function d1Execute(where: string, args: string[]): string {
  return runWrangler(["d1", "execute", DATABASE, ...args, where, "--json"]);
}

async function main(): Promise<void> {
  const where = target();
  const input = new Input();

  const username = (await input.line("Username: ")).trim();
  const usernameProblem = validateUsername(username);
  if (usernameProblem !== undefined) fail(`username: ${usernameProblem}`);

  const { password, generated } = await askPassword(input);

  if (where === "--remote") {
    const answer = await input.line(
      `Create admin "${username}" in the REMOTE database? Type yes: `,
    );
    if (answer.trim() !== "yes") fail("cancelled; nothing was sent");
  }

  const passwordHash = await hashPassword(password);
  const id = uuidv7();
  const sql = buildAdminInsertSql({ id, username, passwordHash, now: Date.now() });

  const dir = mkdtempSync(join(tmpdir(), "llm-hub-admin-"));
  let output: string;
  try {
    const file = join(dir, "admin.sql");
    writeFileSync(file, sql, { mode: 0o600 });
    d1Execute(where, ["--file", file]);
    // A --file run reports no change count, so read the admin's id back and compare.
    output = d1Execute(where, ["--command", ADMIN_ID_QUERY]);
  } catch (error) {
    const text = wranglerOutput(error);
    if (text.includes("no such table: admin_user")) {
      const migrate = where === "--remote" ? "db:migrate:remote" : "db:migrate:local";
      fail(`the database has no admin_user table yet: run pnpm ${migrate} first`);
    }
    fail(`wrangler d1 execute failed:\n${text.trim()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  let storedId: string | undefined;
  try {
    storedId = adminIdFrom(JSON.parse(output.slice(output.indexOf("["))) as unknown);
  } catch {
    storedId = undefined;
  }
  if (storedId === undefined) fail("the insert ran, but no admin row was found: check admin_user");
  if (storedId !== id) {
    console.log("An admin already exists; nothing changed.");
    return;
  }
  console.log(`Admin "${username}" created (${where.slice(2)}). Log in and set up TOTP.`);
  if (generated) {
    console.log(`Generated password (shown once, store it in your password manager):\n${password}`);
  }
}

await main();
