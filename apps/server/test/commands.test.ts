import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { webCrypto } from "@llm-hub/worker/adapters/crypto";
import { buildBackup, readerOf } from "@llm-hub/worker/scripts/backup-sql";
import { describe, expect, it, vi } from "vitest";
import { adminCreate } from "../src/commands/admin-create.js";
import { backup } from "../src/commands/backup.js";
import type { CommandContext } from "../src/commands/command.js";
import { restore } from "../src/commands/restore.js";
import { openDatabase } from "../src/db/open.js";
import {
  ask,
  MIGRATIONS,
  newFile,
  newKey,
  online,
  frame,
  settings,
  start,
  undo,
  ORIGIN,
  PROXY,
} from "./site.js";

const PASSWORD = "a-long-right-password-1";

function context(databaseFile = newFile()) {
  const lines: string[] = [];
  const made: CommandContext = {
    databaseFile,
    backupFolder: `${databaseFile}-backups`,
    totpKey: settings.TOTP_ENC_KEY,
    migrations: MIGRATIONS,
    say: (text) => lines.push(text),
  };
  return { ...made, said: () => lines.join("\n") };
}
function look<T>(file: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file);
  try {
    return work(db);
  } finally {
    db.close();
  }
}
const all = (file: string, sql: string) =>
  look(file, (db) =>
    db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row })),
  );

/** An answer to every question, as from a pipe. */
async function answering<T>(answers: string, work: () => Promise<T>): Promise<T> {
  const input = new PassThrough();
  input.end(answers);
  const stdin = vi
    .spyOn(process, "stdin", "get")
    .mockReturnValue(input as unknown as typeof process.stdin);
  try {
    return await work();
  } finally {
    stdin.mockRestore();
  }
}

const TEXT = `'; DROP TABLE messages; --\n\\n "🙂" ${"नमस्कारा ".repeat(6000)}`;
/** A stopped installation with an admin, a login code, a session, a paused hub and a chat. */
async function filled(file = newFile()) {
  const db = openDatabase({ file, migrations: MIGRATIONS });
  const secret = await webCrypto.aesGcmEncrypt(settings.TOTP_ENC_KEY, webCrypto.newTotpSecret());
  db.prepare(
    "INSERT INTO admin_user (id, username, password_hash, totp_secret_enc, totp_enabled, created_at, updated_at) VALUES ('a', 'owner', 'x', ?, 1, 1, 1)",
  ).run(secret);
  db.exec(
    "INSERT INTO sessions (id_hash, user_id, mfa_passed, created_at, last_seen_at, expires_at) VALUES ('session-hash', 'a', 1, 1, 1, 9)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS hub_state (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO hub_state VALUES ('paused', 'true')",
  );
  db.exec(
    "INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES ('c', 'TITLE-TEXT', 'm', 1, 1)",
  );
  db.prepare(
    "INSERT INTO messages (id, conversation_id, role, content, status, created_at) VALUES ('m', 'c', 'user', ?, 'complete', 1)",
  ).run(TEXT);
  db.close();
  return context(file);
}
const CHAT =
  "SELECT c.title, m.content FROM messages m JOIN conversations c ON c.id = m.conversation_id";
const chat = [{ title: "TITLE-TEXT", content: TEXT }];

/** The file that `pnpm db:backup` makes of the same content on Cloudflare. */
function cloudflareBackup(file: string): string {
  const sql = look(file, (db) => {
    db.exec("DROP TABLE hub_state");
    return buildBackup(readerOf(db)).sql;
  });
  const path = `${newFile()}.sql`;
  writeFileSync(path, sql);
  return path;
}

describe("admin-create", () => {
  it("creates one admin, next to a running server", async () => {
    const { file, db } = await start();
    const first = context(file);
    await answering(`owner\n${PASSWORD}\n`, () => adminCreate(first));
    expect(first.said()).toContain('Admin "owner" created');
    const second = context(file);
    await answering(`other\n${PASSWORD}\n`, () => adminCreate(second));
    expect(second.said()).toBe("An admin already exists; nothing changed.");
    const rows = db.prepare("SELECT username, password_hash FROM admin_user").all();
    expect(rows.map(({ username }) => username)).toEqual(["owner"]);
    expect(await webCrypto.verifyPassword(PASSWORD, String(rows[0]?.password_hash))).toMatchObject({
      ok: true,
    });
  });

  it("shows a password that it made itself, on the terminal only", async () => {
    const { file, db } = await start();
    const made = context(file);
    const terminal = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    let shown: string;
    try {
      await answering("owner\n\n", () => adminCreate(made));
      shown = terminal.mock.calls.map(([text]) => String(text)).join("");
    } finally {
      terminal.mockRestore();
    }
    const password = /:\n([A-Za-z0-9]{24})\n$/.exec(shown)?.[1] ?? "";
    // The owner has no other way to learn it, so it has to be the one that opens the door.
    const stored = db.prepare("SELECT password_hash FROM admin_user").get()?.password_hash;
    expect(await webCrypto.verifyPassword(password, String(stored))).toMatchObject({ ok: true });
    expect(made.said()).toBe('Admin "owner" created. Log in and set up the second factor.');
  });

  it("never shows a password that was typed", async () => {
    const { file } = await start();
    const terminal = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await answering(`owner\n${PASSWORD}\n`, () => adminCreate(context(file)));
      expect(terminal).not.toHaveBeenCalled();
    } finally {
      terminal.mockRestore();
    }
  });

  it.each([
    ["a\n", "username"],
    ["owner\nshort\n", "at least 16"],
  ])("refuses %j", async (answers, message) => {
    const { file, db } = await start();
    await expect(answering(answers, () => adminCreate(context(file)))).rejects.toThrow(message);
    expect(db.prepare("SELECT id FROM admin_user").all()).toEqual([]);
  });

  it("does not make a database", async () => {
    const nowhere = context();
    await expect(adminCreate(nowhere)).rejects.toThrow("Start the server first");
    expect(existsSync(nowhere.databaseFile)).toBe(false);
    look(nowhere.databaseFile, (db) => {
      db.exec("CREATE TABLE other (a)");
    });
    await expect(adminCreate(nowhere)).rejects.toThrow("Start the server first");
  });
});

describe("backup", () => {
  it("has everything but sessions and the hub's state, for this user only", async () => {
    const made = await filled();
    const file = backup(made, new Date(2026, 11, 21, 9, 5, 7));
    expect(basename(file)).toBe("llm-hub-2026-12-21-090507.db");
    expect(readdirSync(made.backupFolder)).toEqual([basename(file)]);
    expect(all(file, CHAT)).toEqual(chat);
    expect(all(file, "SELECT * FROM sessions")).toEqual([]);
    expect(all(file, "SELECT name FROM sqlite_master WHERE name = 'hub_state'")).toEqual([]);
    const bytes = readFileSync(file);
    expect(bytes.includes("session-hash")).toBe(false); // also not in a part that SQLite does not use any more
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(all(made.databaseFile, "SELECT id_hash FROM sessions")).toHaveLength(1);
    expect(made.said()).toContain("       1  messages");
    expect(made.said()).not.toContain("TEXT");
  });

  it("is one moment of a server that goes on writing", async () => {
    const { file, db } = await start();
    const add = db.prepare(
      "INSERT INTO login_attempts (id, ip, at, success, stage) VALUES (?, 'x', 1, 0, 'password')",
    );
    for (let i = 0; i < 50; i++) add.run(`before-${String(i)}`);
    db.exec("BEGIN");
    add.run("not yet");
    const copy = backup(context(file));
    db.exec("COMMIT");
    expect(all(copy, "SELECT count(*) AS n FROM login_attempts")).toEqual([{ n: 50 }]);
    expect(db.prepare("SELECT count(*) AS n FROM login_attempts").get()?.n).toBe(51);
  });

  it("leaves nothing behind when it fails", async () => {
    expect(() => backup(context())).toThrow("no database");
    const made = await filled();
    look(made.databaseFile, (db) => {
      db.exec("PRAGMA foreign_keys = OFF; DELETE FROM conversations");
    });
    expect(() => backup(made)).toThrow("damaged");
    expect(readdirSync(made.backupFolder)).toEqual([]);
  });
});

describe("restore", () => {
  it.each(["container", "Cloudflare"])(
    "puts back a backup from %s, and keeps the old database",
    async (from) => {
      const made = await filled();
      const file =
        from === "container" ? backup(made) : cloudflareBackup((await filled()).databaseFile);
      look(made.databaseFile, (db) => {
        db.exec(
          "DELETE FROM messages; INSERT INTO login_attempts VALUES ('new', 'x', 1, 0, 'password')",
        );
      });
      const name = from === "container" ? basename(file) : file; // found in the folder for backups, too
      await restore(made, name, new Date(2026, 11, 22, 10, 0, 0));
      expect(all(made.databaseFile, CHAT)).toEqual(chat);
      expect(all(made.databaseFile, "SELECT * FROM login_attempts")).toEqual([]);
      expect(all(made.databaseFile, "SELECT * FROM sessions")).toEqual([]);
      const old = `${made.databaseFile}.before-2026-12-22-100000`;
      expect(all(old, "SELECT id FROM login_attempts")).toEqual([{ id: "new" }]);
      expect(made.said()).toContain(old);
      expect(made.said()).not.toContain("WARNING");
      if (process.platform !== "win32")
        expect(statSync(made.databaseFile).mode & 0o777).toBe(0o600);

      const { server, client } = await start(made.databaseFile);
      expect((await client.state()).paused).toBe(false);
      expect(server.sqlite.prepare("SELECT username FROM admin_user").get()).toMatchObject({
        username: "owner",
      });
    },
  );

  it("moves an installation: its admin and API keys work on the new server", async () => {
    const old = await start();
    const key = await newKey(old.server.env);
    await answering(`owner\n${PASSWORD}\n`, () => adminCreate(context(old.file)));
    await old.stop();
    const target = context();
    await restore(target, cloudflareBackup(old.file));
    const { port } = await start(target.databaseFile);
    const login = await fetch(`http://127.0.0.1:${String(port)}/api/auth/login`, {
      method: "POST",
      headers: { ...PROXY, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "owner", password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    const { ws, next } = await online({ port });
    const { answer } = ask(port, key);
    const { id } = await next("inference.request");
    ws.send(frame("inference.delta", { content: "ANSWER-TEXT" }, id));
    expect((await answer).statusCode).toBe(200);
  });

  it("refuses while the server runs", async () => {
    const made = await filled();
    const file = backup(made);
    await start(made.databaseFile);
    await expect(restore(made, file)).rejects.toThrow("Stop it first");
  });

  it("takes the last changes of a server that crashed with the old database", async () => {
    const made = await filled();
    const file = backup(made);
    // A copy of the files of an open database is what a crash leaves.
    const open = new DatabaseSync(made.databaseFile);
    undo.push(() => {
      open.close();
    });
    open.exec(
      "PRAGMA journal_mode = WAL; INSERT INTO login_attempts VALUES ('last', 'x', 1, 0, 'password')",
    );
    const crashed = context();
    for (const part of ["", "-wal"]) cpSync(made.databaseFile + part, crashed.databaseFile + part);
    await restore(crashed, file, new Date(2026, 11, 22, 10, 0, 0));
    expect(all(crashed.databaseFile, "SELECT id FROM login_attempts")).toEqual([]);
    expect(
      all(`${crashed.databaseFile}.before-2026-12-22-100000`, "SELECT id FROM login_attempts"),
    ).toEqual([{ id: "last" }]);
  });

  it("brings an older backup up to date", async () => {
    const older = join(dirname(newFile()), "older-migrations");
    mkdirSync(older, { recursive: true });
    const names = readdirSync(MIGRATIONS)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (const name of names.slice(0, -1)) cpSync(join(MIGRATIONS, name), join(older, name));
    const file = newFile();
    openDatabase({ file, migrations: older }).close();
    const target = context();
    await restore(target, file);
    expect(
      all(target.databaseFile, "SELECT name FROM d1_migrations").map(({ name }) => name),
    ).toEqual(names);
  });

  it("is not disturbed by what a killed restore left", async () => {
    const made = await filled();
    const file = backup(made);
    const next = `${made.databaseFile}.new`;
    const killed = new DatabaseSync(next);
    killed.exec("CREATE TABLE t (a); INSERT INTO t VALUES (1); PRAGMA cache_size = 1; BEGIN");
    killed.exec("UPDATE t SET a = 2; CREATE TABLE u (a); INSERT INTO u VALUES (zeroblob(100000))");
    const journal = readFileSync(`${next}-journal`);
    killed.exec("ROLLBACK");
    killed.close();
    writeFileSync(`${next}-journal`, journal);
    await restore(made, file);
    expect(all(made.databaseFile, CHAT)).toEqual(chat);
    expect(existsSync(`${next}-journal`)).toBe(false);
  });

  it("warns when the login codes will not work", async () => {
    const made = await filled();
    const file = backup(made);
    const other = { ...context(), totpKey: Buffer.alloc(32, 9).toString("base64") };
    await restore(other, file);
    expect(other.said()).toContain("WARNING: TOTP_ENC_KEY");
    expect(all(other.databaseFile, CHAT)).toEqual(chat);
  });

  const db = (sql: string) => {
    const file = newFile();
    openDatabase({ file, migrations: MIGRATIONS }).close();
    look(file, (d) => {
      d.exec(sql);
    });
    return file;
  };
  const text = (content: string | Buffer) => {
    const file = `${newFile()}.sql`;
    writeFileSync(file, content);
    return file;
  };
  it.each<[string, () => string, string]>([
    ["a file that is not there", () => "nothing.db", "There is no file"],
    ["an empty file", () => text(""), "not a backup"],
    ["another text", () => text("hello PROMPT-TEXT"), "not a backup"],
    ["another database", () => text("CREATE TABLE t (a);"), "not a backup"],
    ["half a database", () => text(readFileSync(db("")).subarray(0, 9000)), "damaged"],
    [
      "a newer version",
      () => db("INSERT INTO d1_migrations (name) VALUES ('9999_x.sql')"),
      "newer version",
    ],
    ["a missing index", () => db("DROP INDEX audit_log_at_idx"), "does not fit"],
    [
      "an added trigger",
      () => db("CREATE TRIGGER t AFTER INSERT ON messages BEGIN DELETE FROM messages; END"),
      "does not fit",
    ],
    ["a missing column", () => db("ALTER TABLE audit_log DROP COLUMN details"), "does not fit"],
    [
      "a message without its chat",
      () =>
        db(
          "PRAGMA foreign_keys = OFF; INSERT INTO messages (id, conversation_id, role, content, status, created_at) VALUES ('m', 'gone', 'user', 'x', 'complete', 1)",
        ),
      "does not fit",
    ],
  ])("changes nothing for %s", async (_name, source, message) => {
    const made = await filled();
    const files = () =>
      readdirSync(dirname(made.databaseFile)).filter((name) =>
        name.startsWith(basename(made.databaseFile)),
      );
    const file = source();
    const before = files();
    const failed: unknown = await restore(made, file).catch((error: unknown) => error);
    expect(String(failed)).toContain(message);
    expect(String(failed)).not.toContain("PROMPT-TEXT");
    expect(files().filter((name) => !name.includes("-lock"))).toEqual(before);
    expect(all(made.databaseFile, CHAT)).toEqual(chat);
  });
});
