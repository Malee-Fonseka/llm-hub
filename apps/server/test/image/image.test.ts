import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { Agent, request as httpsRequest, type RequestOptions } from "node:https";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { adminInsert } from "@llm-hub/worker/scripts/admin-questions";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { LeakWatch } from "../../../../packages/protocol/test/log-leaks.js";
import { openDatabase } from "../../src/db/open.js";
import { sqlDatabase } from "../../src/db/sqlite-d1.js";
import { frame, HELLO, MIGRATIONS, MODEL, newKey } from "../site.js";
import { HOST, installation } from "./installation.js";

// An installation as docs/guides/deploy-container.md describes it: the image, Caddy with HTTPS, and the volumes.

const PASSWORD = "a-long-right-password-1";
const site = installation();
let key: string;
let agent: Agent | undefined;
let port: number;

/** Fills a database here, and brings it into the volume like a backup from another machine. */
async function restoreBackup() {
  const file = join(site.folder, "made-here.db");
  const db = openDatabase({ file, migrations: MIGRATIONS });
  key = await newKey({ ...site.secrets, DB: sqlDatabase(db) });
  db.exec((await adminInsert({ username: "owner", password: PASSWORD, generated: false })).sql);
  db.exec("PRAGMA journal_mode = DELETE");
  db.close();
  const receive = ["sh", "-c", "umask 077 && cat > /backups/made-here.db"];
  site.compose(["run", "--rm", "-T", "app", ...receive], readFileSync(file));
  return site.compose([
    "run",
    "--rm",
    "-T",
    "app",
    "node",
    "dist/main.cjs",
    "restore",
    "made-here.db",
  ]);
}

beforeAll(async () => {
  site.compose(["build", "app"]);
  expect(await restoreBackup()).toContain("Restored: /backups/made-here.db");
  site.compose(["up", "--detach", "--wait"]);
  port = site.portOf(443);
  agent = new Agent({ ca: site.authority(), servername: HOST });
});
afterAll(() => {
  agent?.destroy();
  site.remove();
});

interface Call extends RequestOptions {
  readonly headers?: Record<string, string>;
}
function send(path: string, options: Call = {}, body?: object | string) {
  const request = httpsRequest({
    host: "127.0.0.1",
    port,
    path,
    agent,
    ...options,
    headers: { Host: HOST, "Content-Type": "application/json", ...options.headers },
  });
  request.on("error", () => undefined); // a test leaves on purpose
  if (typeof body === "string") request.write(body); // so its size is not announced
  request.end(typeof body === "object" ? JSON.stringify(body) : undefined);
  const response = once(request, "response").then(([message]) => {
    (message as IncomingMessage).on("error", () => undefined);
    return message as IncomingMessage;
  });
  return { request, response };
}
async function call(...what: Parameters<typeof send>) {
  const response = await send(...what).response;
  const parts: Buffer[] = [];
  for await (const part of response) parts.push(part as Buffer);
  const { statusCode: status, headers } = response;
  return { status, headers, text: Buffer.concat(parts).toString() };
}

/** The PC, over the same way as a real one. */
async function connect() {
  const ws = new WebSocket(`wss://127.0.0.1:${String(port)}/node/connect`, {
    agent,
    headers: {
      Host: HOST,
      Authorization: `Bearer ${site.secrets.NODE_TOKEN}`,
      "X-Protocol-Version": "1",
    },
  });
  const frames: { type: string; id?: string }[] = [];
  ws.on("message", (data: Buffer) =>
    frames.push(JSON.parse(data.toString()) as (typeof frames)[0]),
  );
  await once(ws, "open");
  ws.send(HELLO);
  const next = (type: string) =>
    vi.waitFor(
      () => {
        const at = frames.findIndex((f) => f.type === type);
        if (at < 0) throw new Error(`no ${type} yet`);
        return frames.splice(0, at + 1).at(-1)?.id;
      },
      { timeout: 5000 },
    );
  await next("hello.ack");
  return { ws, next };
}
const ask = () =>
  send(
    "/v1/chat/completions",
    { method: "POST", headers: { Authorization: `Bearer ${key}` } },
    { model: MODEL, stream: true, messages: [{ role: "user", content: "PROMPT-TEXT" }] },
  );

it("shows the web app over https, compressed, with its headers", async () => {
  const { status, headers, text } = await call("/chat");
  expect(status).toBe(200);
  expect(text).toContain('<div id="root">');
  expect(headers["content-security-policy"]).toContain("default-src 'self'");
  expect(headers["strict-transport-security"]).toBe("max-age=31536000");
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(text)?.[1] ?? "";
  const packed = await call(script, { headers: { "Accept-Encoding": "gzip" } });
  expect([packed.status, packed.headers["content-encoding"]]).toEqual([200, "gzip"]);
});

it("passes plain http on to the site, but never a key or a password", async () => {
  const plain = async (path: string) => {
    const request = httpRequest({ port: site.portOf(80), path, headers: { Host: HOST } }).end();
    const [response] = (await once(request, "response")) as [IncomingMessage];
    const parts: Buffer[] = [];
    for await (const part of response) parts.push(part as Buffer);
    return {
      status: response.statusCode,
      to: response.headers.location,
      text: String(Buffer.concat(parts)),
    };
  };
  expect(await plain("/chat?a=1")).toMatchObject({ status: 301, to: `https://${HOST}/chat?a=1` });
  for (const path of ["/v1/models", "/api/auth/me", "/node/connect"]) {
    const { status, text } = await plain(path);
    expect(status, path).toBe(403);
    expect(text).toContain("https_required");
  }
});

it("signs the owner in, and writes down the real address of a visitor", async () => {
  const login = (password: string, headers = {}) =>
    call(
      "/api/auth/login",
      { method: "POST", headers: { Origin: `https://${HOST}`, ...headers } },
      { username: "owner", password },
    );
  const forged = {
    "X-Forwarded-For": "203.0.113.66",
    "X-Real-IP": "203.0.113.66",
    Forwarded: "for=203.0.113.66",
  };
  expect((await login("a-long-wrong-password-1", forged)).status).toBe(401);
  const { status, headers } = await login(PASSWORD);
  expect(status).toBe(200);
  expect(headers["set-cookie"]?.[0]).toMatch(/^__Host-session=.+; Secure; /i);

  site.compose(["exec", "-T", "app", "node", "dist/main.cjs", "backup"]);
  const name = site
    .compose(["exec", "-T", "app", "sh", "-c", "ls /backups | grep ^llm-hub"])
    .trim();
  const copy = join(site.folder, "copy.db");
  site.compose(["cp", `app:/backups/${name}`, copy]);
  const db = new DatabaseSync(copy, { readOnly: true });
  const ips = db
    .prepare("SELECT DISTINCT ip FROM login_attempts")
    .all()
    .map(({ ip }) => String(ip));
  db.close();
  expect(ips).toHaveLength(1);
  expect(ips[0]).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  expect(ips[0]).not.toBe("203.0.113.66");
});

it("refuses a body that is too large, and still serves the next visitor", async () => {
  const login = { method: "POST", headers: { Origin: `https://${HOST}` } };
  for (let i = 0; i < 3; i++) {
    expect((await call("/api/auth/login", login, "x".repeat(2_000_000))).status).toBe(400);
    // Caddy sends it on the same connection. If the app had cut that, this would be a 502.
    expect((await call("/api/auth/login", login, {})).status).toBe(400);
  }
});

it("streams piece by piece, and tells the PC when the client leaves", async () => {
  const { ws, next } = await connect();
  const { request, response } = ask();
  const id = await next("inference.request");
  for (const word of ["ONE-TEXT", "TWO-TEXT"]) {
    // The second is written only after the first has arrived.
    ws.send(frame("inference.delta", { content: word }, id));
    let text = "";
    // The hub opens the stream with the first word.
    while (!text.includes(word)) {
      text += String(((await once(await response, "data")) as [Buffer])[0]);
    }
  }
  request.destroy(); // and the model says nothing meanwhile
  expect(await next("inference.cancel")).toBe(id);
  ws.terminate();
});

it("has only the rights it needs", () => {
  const inside = (service: string, command: string) =>
    site.compose(["exec", "-T", service, "sh", "-c", command]).trim();
  expect(inside("app", "id -un; touch /app/x 2>/dev/null || echo read-only")).toBe(
    "node\nread-only",
  );
  expect(inside("app", "stat -c %a /data/llm-hub.db")).toBe("600");
  for (const service of ["app", "caddy"]) {
    expect(inside(service, "grep NoNewPrivs /proc/1/status")).toMatch(/1$/);
  }
  // 400 (hex): ports below 1024, and nothing else.
  expect(inside("caddy", "grep CapBnd /proc/1/status")).toMatch(/\b0+400$/);
  expect(inside("app", "grep CapBnd /proc/1/status")).toMatch(/\b0+$/);
});

it("stops cleanly while an answer runs, and is the same afterwards", async () => {
  const { next } = await connect();
  const { response } = ask();
  const broken = response.then(
    ({ statusCode }) => statusCode,
    () => "broken off",
  );
  await next("inference.request");
  site.compose(["stop"]);
  expect(await broken).not.toBe(200);
  expect(site.compose(["logs", "--no-log-prefix", "app"])).toContain('"msg":"server.stopped"');
  expect(site.compose(["ps", "--all", "--format", "{{.ExitCode}}"]).trim().split("\n")).toEqual([
    "0",
    "0",
  ]);

  site.compose(["up", "--detach", "--wait"]);
  port = site.portOf(443);
  const { ws } = await connect(); // with the same certificate as before
  const models = await call("/v1/models", { headers: { Authorization: `Bearer ${key}` } });
  expect(models.status).toBe(200);
  expect(models.text).toContain(MODEL);
  ws.terminate();
});

it("logs no secret and no private text, also not in the proxy", () => {
  const watch = new LeakWatch({ ...site.secrets, "API key": key });
  for (const line of site.compose(["logs", "--no-log-prefix"]).split("\n")) watch.see(line);
  expect(watch.lines).toBeGreaterThan(10);
  watch.check();
});
