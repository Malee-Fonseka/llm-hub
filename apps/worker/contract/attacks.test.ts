import { request } from "node:http";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { keyUsageMonthly, loginAttempts, models } from "../src/db/schema.js";
import { fromBase32 } from "../src/lib/encoding.js";
import { hashPassword } from "../src/lib/password.js";
import { hotp, totpCounter } from "../src/lib/totp.js";
import { AdminRepository } from "../src/repositories/admin.js";
import { FakeNode } from "./fake-node.js";
import { ALIAS, MODEL, OTHER_MODEL, startWorker } from "./harness.js";

// Attacks on the real Worker over HTTP that have to stay without success (SECURITY §1, task 10.2).

const PASSWORD = "PASSWORD-TEXT-1234";
const HIDDEN_MODEL = "hidden:1b";

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
  await new AdminRepository(worker.db).create({
    id: "0193e7a0-0000-7000-8000-000000000001",
    username: "owner",
    passwordHash: await hashPassword(PASSWORD),
    now: Date.now(),
  });
  await worker.db
    .insert(models)
    .values({ name: HIDDEN_MODEL, installed: true, exposed: false, updatedAt: Date.now() });
}, 60_000);
afterAll(() => worker.close());

interface Call {
  readonly body?: object;
  readonly cookie?: string;
  readonly ip?: string;
}

async function api(method: "GET" | "POST", path: string, { body = {}, cookie, ip }: Call = {}) {
  const response = await fetch(new URL(path, worker.url), {
    method,
    headers: {
      Origin: worker.url.origin,
      "Content-Type": "application/json",
      ...(cookie === undefined ? {} : { Cookie: `__Host-session=${cookie}` }),
      ...(ip === undefined ? {} : { "CF-Connecting-IP": ip }),
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  const session = /__Host-session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
  return { status: response.status, text: await response.text(), session };
}

/** A session after the password, before the second factor. */
async function passwordOnly(ip: string): Promise<string> {
  const { session } = await api("POST", "/api/auth/login", {
    body: { username: "owner", password: PASSWORD },
    ip,
  });
  if (session === undefined) throw new Error("the login gave no session");
  return session;
}

const ask = (key: string, model: string, stream = false) =>
  fetch(new URL("/v1/chat/completions", worker.url), {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream, messages: [{ role: "user", content: "PROMPT-TEXT" }] }),
  });

const count = (statuses: readonly number[], status: number) =>
  statuses.filter((s) => s === status).length;

const PRIVATE_PATHS = [
  "/api/apps",
  "/api/models",
  "/api/conversations",
  "/api/audit",
  "/api/node",
] as const;

describe("with the password, but without the second factor", () => {
  let secret: Uint8Array<ArrayBuffer>;
  let recoveryCodes: string[];

  it("nothing can be read or changed, and the session ends with the enrollment", async () => {
    const cookie = await passwordOnly("198.51.100.1");
    for (const path of PRIVATE_PATHS) {
      expect((await api("GET", path, { cookie })).status, path).toBe(401);
    }
    const body = { currentPassword: PASSWORD, newPassword: "NEW-PASSWORD-TEXT-1234" };
    expect((await api("POST", "/api/auth/password", { cookie, body })).status).toBe(401);

    const enrolled = await api("POST", "/api/auth/totp/enroll", { cookie });
    secret = fromBase32((JSON.parse(enrolled.text) as { secretBase32: string }).secretBase32);
    const code = await hotp(secret, totpCounter(Date.now()));
    const confirmed = await api("POST", "/api/auth/totp/enroll/confirm", {
      cookie,
      body: { code },
    });
    expect(confirmed.status).toBe(200);
    recoveryCodes = (JSON.parse(confirmed.text) as { recoveryCodes: string[] }).recoveryCodes;
    expect((await api("GET", "/api/auth/me", { cookie })).status).toBe(401);
  });

  it("the authenticator app cannot be replaced", async () => {
    const cookie = await passwordOnly("198.51.100.2");
    expect((await api("POST", "/api/auth/totp/enroll", { cookie })).status).toBe(409);
    const body = { code: "000000" };
    const confirmed = await api("POST", "/api/auth/totp/enroll/confirm", { cookie, body });
    expect(confirmed.status).toBe(409);
  });

  it.each(["code", "recoveryCode"])(
    "one %s used five times at once opens one session",
    async (kind) => {
      const net = kind === "code" ? "203.0.113" : "192.0.2";
      const ips = [1, 2, 3, 4, 5].map((n) => `${net}.${String(n)}`);
      const cookies = await Promise.all(ips.map(passwordOnly));
      const value =
        kind === "code" ? await hotp(secret, totpCounter(Date.now()) + 1) : recoveryCodes[0];
      const answers = await Promise.all(
        cookies.map((cookie, i) =>
          api("POST", "/api/auth/totp/verify", {
            cookie,
            body: { [kind]: value },
            ip: ips[i] ?? "",
          }),
        ),
      );
      const statuses = answers.map((a) => a.status);
      expect([count(statuses, 200), count(statuses, 401)]).toEqual([1, 4]);
    },
  );
});

describe("guessing", () => {
  const tried = async (answers: Promise<{ status: number }>[]) => {
    const statuses = (await Promise.all(answers)).map((a) => a.status);
    return [count(statuses, 401), count(statuses, 429)];
  };
  const times = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i));
  beforeEach(() => worker.db.delete(loginAttempts));

  it("at the same moment gives no extra passwords", async () => {
    const guess = (i: number) =>
      api("POST", "/api/auth/login", {
        body: { username: "owner", password: `wrong-${String(i)}` },
        ip: "198.51.100.3",
      });
    expect(await tried(times(50, guess))).toEqual([5, 45]);
  });

  it("codes from many addresses, or one IPv6 network, stops soon", async () => {
    const cookie = await passwordOnly("198.51.100.4");
    const guess = (ip: string) =>
      api("POST", "/api/auth/totp/verify", { cookie, body: { code: "000000" }, ip });
    const network = times(50, (i) => guess(`2001:db8:1:1::${i.toString(16)}`));
    expect(await tried(network)).toEqual([5, 45]);
    const many = times(50, (i) => guess(`2001:db8:2:${i.toString(16)}::1`));
    expect(await tried(many)).toEqual([15, 35]);
  });
});

describe("without a login", () => {
  /** `fetch` tidies up paths, `node:http` sends them as they are. */
  const raw = (path: string) =>
    new Promise<{ text: string; location: string | undefined }>((resolve, reject) => {
      const { hostname, port } = worker.url;
      request({ hostname, port, path }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (part: string) => (text += part));
        response.on("end", () => {
          resolve({ text, location: response.headers.location });
        });
      })
        .on("error", reject)
        .end();
    });

  it.each([
    "//api/apps",
    "/%61pi/apps",
    "/api%2Fapps",
    "/api;/apps",
    "/API/apps",
    "/v1/..%2fapi/apps",
    "/api/auth/me/../../apps",
    "/api/apps/",
  ])("%s gives no data", async (path) => {
    const { text } = await raw(path);
    expect(text).not.toContain('"items"');
  });

  it.each(["//evil.example/apps", "/%2f%2fevil.example/x", "/\\evil.example/x"])(
    "%s does not lead to another site",
    async (path) => {
      const { location } = await raw(path);
      const target = new URL(location ?? "/", worker.url);
      expect(target.host).toBe(worker.url.host);
    },
  );
});

describe("with an API key", () => {
  it("the owner's pages and the PC's address stay closed", async () => {
    const { key } = await worker.createKey();
    const headers = { Authorization: `Bearer ${key}`, Cookie: `__Host-session=${key}` };
    for (const path of PRIVATE_PATHS) {
      expect((await fetch(new URL(path, worker.url), { headers })).status, path).toBe(401);
    }
    expect((await fetch(new URL("/node/connect", worker.url), { headers })).ok).toBe(false);
  });

  it("no other model can be used or seen, under any name", async () => {
    const { key } = await worker.createKey({ allowedModels: [OTHER_MODEL] });
    expect((await ask(key, MODEL)).status).toBe(403);
    expect((await ask(key, ALIAS)).status).toBe(403);
    expect((await ask(key, HIDDEN_MODEL)).status).toBe(404);
    expect((await ask(key, MODEL.toUpperCase())).status).toBe(404);
    const list = await fetch(new URL("/v1/models", worker.url), {
      headers: { Authorization: `Bearer ${key}` },
    });
    const { data } = await list.json<{ data: { id: string }[] }>();
    expect(data.map((m) => m.id)).toEqual([OTHER_MODEL]);
  });

  it("requests sent at once do not get past the limit per minute", async () => {
    const node = await FakeNode.connect(worker.url, worker.nodeToken);
    const { key } = await worker.createKey({ rpmLimit: 3 });
    const burst = Array.from({ length: 12 }, async () => (await ask(key, MODEL)).status);
    for (let i = 0; i < 3; i++) await node.answer("ANSWER-TEXT");
    const statuses = await Promise.all(burst);
    expect([count(statuses, 200), count(statuses, 429)]).toEqual([3, 9]);
    await node.close();
  });

  it("a busy key does not keep another one out", async () => {
    const node = await FakeNode.connect(worker.url, worker.nodeToken);
    const [busy, other] = [await worker.createKey(), await worker.createKey()];
    /** Sends until the key's places are taken: a refusal shows that the others are in the queue. */
    const fill = async ({ key }: { key: string }, count: number) => {
      const sent = Array.from({ length: count }, () => ask(key, MODEL));
      const refused = await Promise.any(
        sent.map(async (answer) => {
          const response = await answer;
          if (response.ok) throw new Error("answered");
          return response;
        }),
      );
      expect([refused.status, refused.headers.get("Retry-After")]).toEqual([429, "10"]);
      expect(await refused.text()).toContain('"code":"key_queue_full"');
      return sent.map(async (answer) => (await answer).status);
    };
    const first = await fill(busy, 6);
    const running = await node.nextRequest();
    const second = await fill(other, 5);

    node.done(running.id);
    const order: string[] = [];
    const note = (name: string, answers: Promise<number>[]) =>
      answers.map(async (answer) => {
        const status = await answer;
        if (status === 200) order.push(name);
        return status;
      });
    const all = [...note("busy", first), ...note("other", second)];
    for (let i = 1; i <= 8; i++) {
      await node.answer("ANSWER-TEXT");
      await vi.waitFor(() => {
        expect(order).toHaveLength(i + 1);
      });
    }
    // The other key came last, and is next. Then they take turns.
    expect(order).toEqual(["busy", ...Array<string[]>(4).fill(["other", "busy"]).flat()]);
    const statuses = await Promise.all(all);
    expect([count(statuses, 200), count(statuses, 429)]).toEqual([9, 2]);
    await node.close();
  });

  it("leaving before the end is not free", async () => {
    const node = await FakeNode.connect(worker.url, worker.nodeToken);
    const { key, id: keyRow } = await worker.createKey({ monthlyTokenQuota: 100 });
    const answer = ask(key, MODEL, true);
    const { id } = await node.nextRequest();
    node.delta(id, "ANSWER-TEXT ".repeat(50));
    await (await answer).body?.cancel();
    // The hub learns that the client has gone when it writes to it, and a model goes on writing.
    const writing = setInterval(() => {
      node.delta(id, "x");
    }, 50);
    await node.next("inference.cancel").finally(() => {
      clearInterval(writing);
    });
    await vi.waitFor(async () => {
      const [usage] = await worker.db
        .select()
        .from(keyUsageMonthly)
        .where(eq(keyUsageMonthly.apiKeyId, keyRow));
      expect(usage?.tokens).toBeGreaterThan(100);
    });
    expect((await ask(key, MODEL)).status).toBe(429);
    await node.close();
  });

  it("deeply nested bodies and large ones of unknown size are refused", async () => {
    const { key } = await worker.createKey();
    const post = (body: BodyInit) =>
      fetch(new URL("/v1/chat/completions", worker.url), {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body,
        duplex: "half",
      } as RequestInit);
    expect((await post("[".repeat(900_000))).status).toBe(400);
    // 2 MB in pieces, so no Content-Length tells the size before.
    let pieces = 10;
    const unannounced = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pieces-- > 0) controller.enqueue(new Uint8Array(200_000).fill(97));
        else controller.close();
      },
    });
    expect((await post(unannounced)).status).toBe(413);
  });
});

describe("with the PC's token", () => {
  it("an answer without an end is ended", async () => {
    const node = await FakeNode.connect(worker.url, worker.nodeToken);
    const { key } = await worker.createKey();
    const answer = ask(key, MODEL);
    const { id } = await node.nextRequest();
    for (let i = 0; i < 11; i++) node.delta(id, "x".repeat(100_000));
    expect((await answer).status).toBe(502);
    await node.next("inference.cancel");
    await node.close();
  });

  it("frames with odd names or for unknown requests change nothing", async () => {
    const node = await FakeNode.connect(worker.url, worker.nodeToken);
    const { key } = await worker.createKey();
    const stranger = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
    for (const type of ["__proto__", "constructor", "toString", "hello.ack"]) {
      node.sendRaw(type, {});
    }
    node.sendRaw("inference.delta", { content: "FALSE-TEXT" }, stranger);
    const answer = ask(key, MODEL);
    await node.answer("ANSWER-TEXT");
    const text = await (await answer).text();
    expect(text).toContain("ANSWER-TEXT");
    expect(text).not.toContain("FALSE-TEXT");
    await node.close();
  });
});
