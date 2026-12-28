import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { inject } from "vitest";
import { LeakWatch } from "../../../../packages/protocol/test/log-leaks.js";
import { startWith } from "../../../worker/contract/harness.js";
import { sqlDatabase } from "../../src/db/sqlite-d1.js";
import { startProxy, VISITOR_HEADER } from "./proxy.js";
import type {} from "./build.js";

// Setup file: llm-hub is the container's program, a process of its own behind a proxy. The tests read and write its
// database next to it, as its commands do.

const ORIGIN = "https://hub.example.com";
const base64Key = () => randomBytes(32).toString("base64");

startWith(async () => {
  const folder = mkdtempSync(join(tmpdir(), "llm-hub-contract-"));
  const file = join(folder, "llm-hub.db");
  const secrets = {
    NODE_TOKEN: base64Key(),
    TOTP_ENC_KEY: base64Key(),
    API_KEY_PEPPER: base64Key(),
  };
  const watch = new LeakWatch(secrets);
  let program: ChildProcess;
  let port = 0;

  const run = async () => {
    const child = spawn(process.execPath, [join(inject("dist"), "main.cjs")], {
      env: {
        SystemRoot: process.env.SystemRoot, // Windows needs it
        ...secrets,
        PUBLIC_URL: ORIGIN,
        DATABASE_FILE: file,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    program = child;
    const seen: string[] = [];
    port = await new Promise<number>((resolve, reject) => {
      for (const input of [child.stdout, child.stderr]) {
        createInterface({ input }).on("line", (line) => {
          watch.see(line);
          seen.push(line);
          const started = /"port":(\d+)/.exec(line)?.[1];
          if (started !== undefined) resolve(Number(started));
        });
      }
      child.once("close", () => {
        reject(new Error(`the program has ended:\n${seen.join("\n")}`));
      });
    });
  };
  const kill = async () => {
    if (program.exitCode !== null || program.signalCode !== null) return; // it has ended by itself
    const ended = once(program, "close");
    program.kill("SIGKILL");
    await ended;
  };

  await run();
  const proxy = await startProxy(() => port);
  const sqlite = new DatabaseSync(file, { timeout: 5000, enableForeignKeyConstraints: true });
  return {
    url: proxy.url,
    origin: ORIGIN,
    env: { DB: sqlDatabase(sqlite), ...secrets },
    from: (ip) => ({ [VISITOR_HEADER]: ip }),
    crash: async () => {
      await kill();
      await run();
    },
    close: async () => {
      proxy.close();
      sqlite.close();
      await kill();
      rmSync(folder, { recursive: true, force: true });
      if (watch.lines === 0) throw new Error("the program's lines did not arrive");
      watch.check();
    },
  };
});
