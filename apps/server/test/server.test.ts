import { once } from "node:events";
import { Agent, request as httpRequest, type IncomingMessage } from "node:http";
import { connect as connectTcp } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { DatabaseInUseError, lockDatabase } from "../src/db/lock.js";
import { Pages } from "../src/pages.js";
import { LlmHubServer } from "../src/server.js";
import {
  ask,
  connect,
  frame,
  MODEL,
  newFile,
  newKey,
  online,
  ORIGIN,
  PROXY,
  start,
  undo,
  MIGRATIONS,
  settings,
  WEB,
} from "./site.js";

type Headers = Record<string, string>;

/** `fetch` does not let a test choose `Host`. */
async function call(port: number, path: string, headers: Headers = PROXY, body?: object) {
  const method = body === undefined ? "GET" : "POST";
  const request = httpRequest({ port, path, method, headers, agent: false });
  request.end(body === undefined ? undefined : JSON.stringify(body));
  const [answer] = (await once(request, "response")) as [IncomingMessage];
  const text = Buffer.concat((await answer.toArray()) as Buffer[]).toString();
  return { status: answer.statusCode, headers: answer.headers, text };
}
const login = (port: number, headers: Headers) =>
  call(
    port,
    "/api/auth/login",
    { ...PROXY, Origin: ORIGIN, "Content-Type": "application/json", ...headers },
    { username: "owner", password: "a-long-wrong-password-1" },
  );

describe("a visitor", () => {
  it("cannot choose the address that failed logins are counted for", async () => {
    const { port, db } = await start();
    const statuses: (number | undefined)[] = [];
    for (let i = 0; i < 12 && statuses.at(-1) !== 429; i++) {
      const invented = `198.51.100.${String(i)}`;
      const headers = { "X-Forwarded-For": `${invented}, 192.0.2.7`, "CF-Connecting-IP": invented };
      statuses.push((await login(port, headers)).status);
    }
    expect(statuses.at(-1)).toBe(429);
    const rows = db.prepare("SELECT DISTINCT ip FROM login_attempts").all();
    expect(rows.map(({ ip }) => ip)).toEqual(["192.0.2.7"]);
    expect((await login(port, { "X-Forwarded-For": "192.0.2.8" })).status).toBe(401);
  });

  it.each([
    ["plain http", { "X-Forwarded-Proto": "http" }],
    ["an invented https before the proxy's word", { "X-Forwarded-Proto": "https, http" }],
    ["no word of a proxy", undefined],
  ])("cannot use the API with %s", async (_name, headers) => {
    const { port } = await start();
    for (const path of ["/v1/models", "/api/auth/me", "/node/connect"]) {
      const { status, text } = await call(port, path, headers ?? {});
      expect(status).toBe(403);
      expect(text).toContain("https_required");
    }
    expect(await call(port, "/health", {})).toMatchObject({ status: 200 });
    const page = await call(port, "/chat/1", {});
    expect(page).toMatchObject({ status: 200, text: "<title>llm-hub</title>" });
  });

  it("must come from the site itself to change something", async () => {
    const { port } = await start();
    const inside = { Host: "llm-hub:8080" }; // what the proxy may call the server
    expect((await login(port, inside)).status).toBe(401);
    for (const Origin of ["https://evil.example.com", "http://llm-hub:8080"]) {
      expect((await login(port, { ...inside, Origin })).status).toBe(403);
    }
  });

  it("of a site on localhost is not described by headers, and uses that name", async () => {
    const origin = "http://localhost:8080";
    const { port, db } = await start(newFile(), origin);
    const headers = { Origin: origin, "X-Forwarded-For": "192.0.2.9", "X-Forwarded-Proto": "http" };
    expect((await login(port, { ...headers, Host: "localhost:8080" })).status).toBe(401);
    expect(db.prepare("SELECT ip FROM login_attempts").all()).toMatchObject([{ ip: "127.0.0.1" }]);
    const { status, text } = await login(port, { ...headers, Host: "192.168.1.20:8080" });
    expect(status).toBe(403);
    expect(text).toContain("https_required");
  });

  it("gets 400 for a request that makes no sense", async () => {
    const { port } = await start();
    expect((await call(port, "/health", { Host: "a b" })).status).toBe(400);
    expect((await call(port, "/health")).status).toBe(200);
  });
});

describe("a client", () => {
  it.each([
    ["before the first word", []],
    ["after some words", ["one ", "two "]],
  ])("that leaves %s stops the PC", async (_when, words) => {
    const { port, server } = await start();
    const key = await newKey(server.env);
    const { ws, next } = await online({ port });
    const { request, answer } = ask(port, key);
    const { id } = await next("inference.request");
    for (const content of words) ws.send(frame("inference.delta", { content }, id));
    if (words.length > 0) {
      const [piece] = (await once(await answer, "data")) as [Buffer];
      expect(piece.toString()).toContain("one "); // before the answer has ended
    }
    request.destroy();
    expect((await next("inference.cancel")).id).toBe(id);
  });

  it("that sends too much is told so before all has arrived", async () => {
    const { port, server } = await start();
    const headers = { ...PROXY, Authorization: `Bearer ${await newKey(server.env)}` };
    // Like a proxy, which keeps its connection. One that is closed at once can lose the answer.
    const agent = new Agent({ keepAlive: true });
    undo.push(() => {
      agent.destroy();
    });
    const path = "/v1/chat/completions";
    const request = httpRequest({ port, path, method: "POST", headers, agent });
    const answer = once(request, "response").then(([message]) => message as IncomingMessage);
    const over = answer.then(() => "answered");
    request.on("error", () => undefined); // the server does not read the rest
    const piece = Buffer.alloc(1_000_000, "x");
    let sent = 0;
    for (let state = ""; state !== "answered" && sent < 100; sent += 1) {
      const written = new Promise<string>((resolve) => {
        request.write(piece, () => {
          resolve("written");
        });
      });
      state = await Promise.race([over, written]);
    }
    expect((await answer).statusCode).toBe(413);
    expect(sent).toBeLessThan(100);
    request.destroy();
  });
});

describe("a connection that the proxy uses for many visitors", () => {
  it("still serves the next one after a body that was too large", async () => {
    const { port } = await start();
    const socket = connectTcp(port, "127.0.0.1");
    undo.push(() => {
      socket.destroy();
    });
    const lines = (...more: string[]) =>
      [
        "POST /api/auth/login HTTP/1.1",
        "Host: hub.example.com",
        `Origin: ${ORIGIN}`,
        "Content-Type: application/json",
        ...Object.entries(PROXY).map(([name, value]) => `${name}: ${value}`),
        ...more,
        "\r\n",
      ].join("\r\n");
    const size = 2_000_000; // unannounced, so the server has to read to notice it
    socket.write(lines("Transfer-Encoding: chunked"));
    socket.write(`${size.toString(16)}\r\n${"x".repeat(size)}\r\n0\r\n\r\n`);
    socket.write(`${lines("Content-Length: 2")}{}`);
    let text = "";
    socket.on("data", (data: Buffer) => (text += data.toString()));
    await vi.waitFor(
      () => {
        expect(text.match(/HTTP\/1\.1 \d+/g)).toEqual(["HTTP/1.1 400", "HTTP/1.1 400"]);
      },
      { timeout: 3000 },
    );
  });
});

describe("one server per database", () => {
  it("is all that can run, until it ends", async () => {
    const { file, stop } = await start();
    expect(() => lockDatabase(file, 0)).toThrow(DatabaseInUseError);
    await stop();
    lockDatabase(file, 0).release();
  });

  it("leaves the database free when it cannot start", async () => {
    const { port } = await start();
    const file = newFile();
    const options = {
      settings: { ...settings, DATABASE_FILE: file, PORT: port },
      pages: new Pages(WEB),
      migrations: MIGRATIONS,
    };
    await expect(LlmHubServer.start(options)).rejects.toThrow("EADDRINUSE");
    lockDatabase(file, 0).release();
  });
});

describe("a stop", () => {
  /** More than the system keeps for a connection: 3.6 MB, because JSON writes this character with 6 bytes. */
  const PIECE = "\u0001".repeat(15_000);
  const PIECES = 40;

  it("lets clients read the end, and does not wait for connections that are only kept", async () => {
    const { port, server, stop } = await start();
    const key = await newKey(server.env);
    const { ws, next, closed } = await online({ port });
    const agent = new Agent({ keepAlive: true });
    undo.push(() => {
      agent.destroy();
    });
    const { answer } = ask(port, key, { agent });
    const { id } = await next("inference.request");
    ws.send(frame("inference.delta", { content: "ANSWER-TEXT" }, id));
    const pieces = (await answer).toArray();
    await fetch(`http://127.0.0.1:${String(port)}/health`); // keeps its connection, too

    const from = performance.now();
    await stop();
    expect(performance.now() - from).toBeLessThan(1000);
    const text = Buffer.concat((await pieces) as Buffer[]).toString();
    expect(text).toContain("ANSWER-TEXT");
    expect(text).toContain("node_disconnected");
    expect((await closed).code).toBe(1001);
    await expect(connect({ port })).rejects.toThrow("ECONNREFUSED");
  });

  it("cuts off a client that does not read, after a while", async () => {
    const { port, server, stop } = await start();
    const key = await newKey(server.env);
    const { ws, next, pongs } = await online({ port });
    const body = JSON.stringify({
      model: MODEL,
      stream: true,
      messages: [{ role: "user", content: "PROMPT-TEXT" }],
    });
    const socket = connectTcp(port, "127.0.0.1");
    undo.push(() => socket.destroy());
    socket.on("error", () => undefined).pause();
    const headers = {
      Host: "x",
      ...PROXY,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "Content-Length": String(body.length),
    };
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
    socket.write(`POST /v1/chat/completions HTTP/1.1\r\n${lines.join("")}\r\n${body}`);
    const { id } = await next("inference.request");
    for (let i = 0; i < PIECES; i++) {
      ws.send(frame("inference.delta", { content: PIECE }, id));
    }
    ws.send("ping"); // answered when all before it has arrived
    await vi.waitFor(() => {
      expect(pongs()).toBe(1);
    });
    const from = performance.now();
    await stop();
    const took = performance.now() - from;
    expect(took).toBeGreaterThan(2500);
    expect(took).toBeLessThan(4500);
  });

  it("sends all that was written to a client that reads slowly", async () => {
    const { port, server, stop } = await start();
    const key = await newKey(server.env);
    const { ws, next, pongs } = await online({ port });
    const { answer } = ask(port, key, { agent: new Agent({ keepAlive: true }) });
    const { id } = await next("inference.request");
    for (let i = 0; i < PIECES; i++) {
      ws.send(frame("inference.delta", { content: PIECE }, id));
    }
    ws.send("ping"); // answered when all before it has arrived
    await vi.waitFor(() => {
      expect(pongs()).toBe(1);
    });
    const message = await answer;
    const stopping = stop();
    await sleep(300);
    const text = Buffer.concat((await message.toArray()) as Buffer[]).toString();
    expect(text.length).toBeGreaterThan(PIECES * PIECE.length * 6);
    expect(text).toContain("node_disconnected");
    await stopping;
  });

  it("sends a connector away that comes in while the others leave", async () => {
    const { server, stop } = await start();
    const ws = { terminate: vi.fn() };
    const stopping = stop();
    server.hub.accept(ws as unknown as WebSocket, { version: "1", tokenHash: null, ip: undefined });
    expect(ws.terminate).toHaveBeenCalledOnce();
    await stopping;
  });
});
