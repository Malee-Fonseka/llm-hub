import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, expect, it } from "vitest";
import { sqlDatabase } from "../src/db/sqlite-d1.js";
import { ask, frame, newFile, newKey, online, ORIGIN, PROXY, settings, undo, WEB } from "./site.js";

// The program as the container starts it: one file, the web app and the migrations.

const dist = join(dirname(WEB), "dist");
beforeAll(() => {
  const script = fileURLToPath(new URL("../build.mjs", import.meta.url).href);
  execFileSync(process.execPath, [script, dist, WEB]);
});

function run(changes: Record<string, string>, args: readonly string[] = [], answers = "") {
  const env = { ...settings, PORT: "0", DATABASE_FILE: newFile(), ...changes };
  const child = spawn(process.execPath, [join(dist, "main.cjs"), ...args], {
    env: { SystemRoot: process.env.SystemRoot, ...env },
  });
  child.stdin.end(answers);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data: Buffer) => (output += data.toString()));
  }
  const ended = once(child, "close").then(([code]) => code as number | null);
  undo.push(() => {
    child.kill("SIGKILL");
    return ended;
  });
  const until = async (pattern: RegExp) => {
    for (;;) {
      const found = pattern.exec(output);
      if (found !== null) return found;
      await Promise.race([
        once(child.stdout, "data"),
        ended.then(() => {
          if (!pattern.test(output)) throw new Error(`it has ended: ${output}`);
        }),
      ]);
    }
  };
  return { child, env, ended, until, output: () => output };
}

it("says which settings are wrong, without their values, and ends", async () => {
  const { ended, output } = run({
    PUBLIC_URL: "http://hub.example.com",
    NODE_TOKEN: "short-token",
  });
  expect(await ended).toBe(1);
  expect(output()).toContain("- PUBLIC_URL: must start with https://");
  expect(output()).toContain("- NODE_TOKEN: must be at least 32 characters");
  expect(output()).not.toMatch(/short-token|hub\.example\.com/);
});

it("serves the site, signs the owner in, answers and stops", async () => {
  const { child, env, ended, until, output } = run({});
  const port = Number((await until(/"port":(\d+)/))[1]);
  const base = `http://127.0.0.1:${String(port)}`;
  expect(await (await fetch(`${base}/chat`)).text()).toBe("<title>llm-hub</title>");

  // Another program on the same file, as the admin commands will be.
  const sqlite = new DatabaseSync(env.DATABASE_FILE);
  undo.push(() => {
    sqlite.close();
  });
  const password = "a-long-right-password-1";
  const command = (name: string, answers = "") =>
    run({ DATABASE_FILE: env.DATABASE_FILE }, [name], answers);
  const create = command("admin-create", `owner\n${password}\n`);
  expect(await create.ended).toBe(0);
  expect(create.output()).toContain('Admin "owner" created');
  expect(create.output()).not.toContain(password);
  const saved = command("backup");
  expect(await saved.ended).toBe(0);
  expect(saved.output()).toMatch(/1 {2}admin_user\n[^]*Saved and checked: .+\.db/);
  const key = await newKey({ ...settings, DB: sqlDatabase(sqlite) });

  const signedIn = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { ...PROXY, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password }),
  });
  expect(signedIn.status).toBe(200);
  expect(signedIn.headers.get("set-cookie")).toMatch(/^__Host-session=.+; Secure; /i);

  const { ws, next } = await online({ port });
  const { answer } = ask(port, key);
  const { id } = await next("inference.request");
  ws.send(frame("inference.delta", { content: "ANSWER-TEXT" }, id));
  const [piece] = (await once(await answer, "data")) as [Buffer];
  expect(piece.toString()).toContain("ANSWER-TEXT");

  child.kill("SIGTERM");
  const code = await ended;
  if (process.platform !== "win32") {
    // Windows has no signals: there the program just ends.
    expect(code).toBe(0);
    expect(output()).toContain('"msg":"server.stopped"');
  }
  expect(output()).not.toMatch(/-TEXT|right-password|test-node-token|Warning/);
}, 30_000);

it("explains its commands", async () => {
  for (const args of [["bakcup"], ["restore"], ["backup", "now"]]) {
    const { ended, output } = run({}, args);
    expect(await ended).toBe(1);
    expect(output()).toContain("restore <file>");
  }
});
