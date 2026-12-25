import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { webCrypto } from "../src/adapters/crypto.js";
import {
  ADMIN_ID_QUERY,
  adminIdFrom,
  buildAdminInsertSql,
  GENERATED_LENGTH,
  generatePassword,
  PASSWORD_ALPHABET,
  sqlString,
  validatePassword,
  validateUsername,
} from "../src/lib/admin-bootstrap.js";
import { hashPassword } from "../src/lib/password.js";
import { resetAuthTables } from "./db-helpers.js";

const NOW = 1_800_000_000_000;
const insert = (extra: Partial<Parameters<typeof buildAdminInsertSql>[0]> = {}) =>
  buildAdminInsertSql({
    id: "0193b7f2-6c1e-7a3b-8c4d-000000000001",
    username: "owner",
    passwordHash: "pbkdf2-sha256$15000$c2FsdA$aGFzaA",
    now: NOW,
    ...extra,
  });

beforeEach(resetAuthTables);

describe("sqlString", () => {
  it.each([
    ["plain", "'plain'"],
    ["o'brien", "'o''brien'"],
    ["''", "''''''"],
    ["", "''"],
    ["ünïcødé ✓", "'ünïcødé ✓'"],
  ])("quotes %j as %s", (value, literal) => {
    expect(sqlString(value)).toBe(literal);
  });

  it("refuses NUL", () => {
    expect(() => sqlString("a\0b")).toThrow(/NUL/);
  });
});

describe("buildAdminInsertSql", () => {
  it("builds the single-admin insert", () => {
    expect(insert()).toBe(
      "INSERT INTO admin_user (id, username, password_hash, totp_secret_enc, totp_enabled, totp_last_counter, created_at, updated_at)\n" +
        "SELECT '0193b7f2-6c1e-7a3b-8c4d-000000000001', 'owner', 'pbkdf2-sha256$15000$c2FsdA$aGFzaA', NULL, 0, NULL, 1800000000000, 1800000000000\n" +
        "WHERE NOT EXISTS (SELECT 1 FROM admin_user);\n",
    );
    expect(() => insert({ now: 1.5 })).toThrow();
  });

  it("inserts once on the real schema, then changes nothing", async () => {
    const first = await env.DB.prepare(insert()).run();
    expect(first.meta.changes).toBe(1);
    const second = await env.DB.prepare(
      insert({ id: "0193b7f2-6c1e-7a3b-8c4d-000000000002", username: "other" }),
    ).run();
    expect(second.meta.changes).toBe(0);
    const row = await env.DB.prepare(
      "SELECT username, totp_enabled, totp_secret_enc, created_at FROM admin_user",
    ).first();
    expect(row).toEqual({
      username: "owner",
      totp_enabled: 0,
      totp_secret_enc: null,
      created_at: NOW,
    });
  });

  it("stores an injection attempt as plain text", async () => {
    const evil = "x'); DROP TABLE admin_user; --";
    await env.DB.exec(insert({ passwordHash: evil }).replaceAll("\n", " "));
    const row = await env.DB.prepare("SELECT password_hash FROM admin_user").first<{
      password_hash: string;
    }>();
    expect(row?.password_hash).toBe(evil);
  });
});

describe("input rules", () => {
  it.each([
    ["ab", false],
    ["abc", true],
    ["a".repeat(64), true],
    ["a".repeat(65), false],
    ["owner.name_1-x", true],
    ["owner name", false],
    ["owner'", false],
    ["ünï", false],
  ])("username %j valid: %s", (username, valid) => {
    expect(validateUsername(username) === undefined).toBe(valid);
  });

  it.each([
    [15, false],
    [16, true],
    [1024, true],
    [1025, false],
  ])("password of %i characters valid: %s", (length, valid) => {
    expect(validatePassword("p".repeat(length)) === undefined).toBe(valid);
  });

  it("counts code points, not UTF-16 units", () => {
    expect(validatePassword("😀".repeat(15))).toBeDefined();
    expect(validatePassword("😀".repeat(16))).toBeUndefined();
  });
});

describe("generatePassword", () => {
  it("makes 24 characters from the alphabet, all different across runs", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const password = generatePassword();
      expect(password).toHaveLength(GENERATED_LENGTH);
      for (const ch of password) expect(PASSWORD_ALPHABET).toContain(ch);
      expect(validatePassword(password)).toBeUndefined();
      seen.add(password);
    }
    expect(seen.size).toBe(200);
  });

  it("hashes like the script and verifies with the Worker's adapter", async () => {
    const password = generatePassword();
    const stored = await hashPassword(password);
    expect(await webCrypto.verifyPassword(password, stored)).toEqual({
      ok: true,
      needsRehash: false,
    });
  });
});

describe("adminIdFrom", () => {
  it.each([
    ["the id", [{ results: [{ id: "a1" }], success: true, meta: { duration: 0 } }], "a1"],
    ["no admin", [{ results: [], success: true }], undefined],
    ["id not a string", [{ results: [{ id: 1 }] }], undefined],
    ["unknown shape", [{ success: true }], undefined],
    ["not an array", { results: [{ id: "a1" }] }, undefined],
  ])("%s", (_label, output, expected) => {
    expect(adminIdFrom(output)).toBe(expected);
  });

  it("reads back the row the insert created", async () => {
    await env.DB.prepare(insert()).run();
    const { results } = await env.DB.prepare(ADMIN_ID_QUERY).all();
    expect(adminIdFrom([{ results }])).toBe("0193b7f2-6c1e-7a3b-8c4d-000000000001");
  });
});
