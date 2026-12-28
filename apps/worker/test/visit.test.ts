import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { cloudflareVisit } from "../src/adapters/cloudflare-visit.js";
import { createApp } from "../src/app.js";
import { auditLog, loginAttempts } from "../src/db/schema.js";
import type { Visit } from "../src/types.js";
import { addAdmin, apiHeaders } from "./api-session-helpers.js";
import { db, resetAuthTables } from "./db-helpers.js";

// The checks use what the platform says about a visit, and no header that a visitor could write
// (task 13.2, SECURITY §3, §4, §8).

const SITE = "https://hub.example.com";
const FORGED = "203.0.113.66";

/** A platform behind a proxy: the app itself is reached over http, under another name. */
const login = (visit: Partial<Visit>, headers: Record<string, string> = {}) =>
  createApp({ visit: () => ({ ip: "192.0.2.1", origin: SITE, secure: true, ...visit }) }).request(
    "http://app:8080/api/auth/login",
    {
      method: "POST",
      headers: apiHeaders(undefined, { Origin: SITE, "CF-Connecting-IP": FORGED, ...headers }),
      body: JSON.stringify({ username: "owner", password: "not-the-password" }),
    },
    env,
  );

beforeEach(async () => {
  await resetAuthTables();
  await addAdmin();
});

describe("on another platform", () => {
  it("counts a failed login for the platform's address, not for a forged one", async () => {
    expect((await login({})).status).toBe(401);
    const sources = (await db().select({ ip: loginAttempts.ip }).from(loginAttempts)).map(
      (r) => r.ip,
    );
    expect(sources).toEqual(["192.0.2.1"]);
    expect(JSON.stringify(await db().select().from(auditLog))).not.toContain(FORGED);
  });

  it("locks out one address, whatever its headers say", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await login({}, { "CF-Connecting-IP": `203.0.113.${String(i)}` })).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it("compares the Origin with the site's own address, not with the app's", async () => {
    expect((await login({}, { Origin: "http://app:8080" })).status).toBe(403);
    expect((await login({ origin: "https://other.example.com" })).status).toBe(403);
  });

  it("refuses plain http, also when the app's name is a local one or a header says https", async () => {
    const headers = { "CF-Visitor": '{"scheme":"https"}', Host: "localhost" };
    const res = await login({ secure: false }, headers);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "https_required" } });
  });
});

describe("on Cloudflare", () => {
  const visit = (url: string, headers: Record<string, string> = {}) =>
    cloudflareVisit(new Request(url, { headers }));

  it("comes from Cloudflare's headers and the address of the request", () => {
    expect(visit(`${SITE}/x?y`, { "CF-Connecting-IP": "192.0.2.7" })).toEqual({
      ip: "192.0.2.7",
      origin: SITE,
      secure: true,
    });
    expect(visit(SITE).ip).toBeUndefined();
  });

  it.each([
    ["http://hub.example.com/", {}, false],
    [SITE, { "CF-Visitor": '{"scheme":"http"}' }, false],
    [SITE, { "CF-Visitor": '{"scheme":"https"}' }, true],
    ["http://localhost:8787/", {}, true],
  ])("%s with %o: secure is %s", (url, headers, secure) => {
    expect(visit(url, headers as Record<string, string>).secure).toBe(secure);
  });
});
