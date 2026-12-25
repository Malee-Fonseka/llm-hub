import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hubStub } from "../src/adapters/hub.js";
import { AuditRepository } from "../src/repositories/audit.js";
import { db, resetAuthTables } from "./db-helpers.js";
import { closeAll, connect, eventually } from "./node-helpers.js";

const audit = () => new AuditRepository(db());
const actions = async () => (await audit().list(20)).map((r) => r.action).reverse();

beforeEach(async () => {
  await resetAuthTables();
  await runInDurableObject(hubStub(env), async (_instance, ctx) => {
    for (const ws of ctx.getWebSockets()) ws.close(1000, "test-reset");
    await ctx.storage.deleteAll();
    await ctx.storage.deleteAlarm();
  });
  await resetAuthTables(); // the reset above may itself be audited as a disconnect
});

afterEach(closeAll);

describe("node audit events", () => {
  it("writes connected, replaced and disconnected rows with the connector's IP", async () => {
    const first = await connect({ "CF-Connecting-IP": "203.0.113.7" });
    await eventually(async () => {
      expect(await actions()).toEqual(["node.connected"]);
    });
    const second = await connect({ "CF-Connecting-IP": "203.0.113.8" });
    await first.closed;
    second.ws.close(1000, "bye");
    // The replaced socket's own close (4000) is audited too.
    await eventually(async () => {
      expect(await actions()).toEqual([
        "node.connected",
        "node.replaced",
        "node.connected",
        "node.disconnected",
        "node.disconnected",
      ]);
    });
    const rows = (await audit().list(20)).reverse();
    const firstId = rows[0]?.details?.connectionId;
    const secondId = rows[2]?.details?.connectionId;
    expect(rows[0]).toMatchObject({
      action: "node.connected",
      ip: "203.0.113.7",
      details: { protocolVersion: "1" },
    });
    expect(rows[1]).toMatchObject({
      action: "node.replaced",
      ip: "203.0.113.8",
      details: { connectionId: firstId },
    });
    expect(rows[2]).toMatchObject({ action: "node.connected", ip: "203.0.113.8" });
    expect(rows[3]).toMatchObject({ details: { connectionId: firstId, code: 4000 } });
    expect(rows[4]).toMatchObject({
      details: { connectionId: secondId, code: 1000, wasClean: true, hadHello: false },
    });
  });

  it("does not let one that connects again and again fill the log", async () => {
    await evictDurableObject(hubStub(env)); // forgets the connections of other tests
    for (let i = 0; i < 9; i++) await connect();
    closeAll();
    const count = (action: string, all: readonly string[]) =>
      all.filter((a) => a === action).length;
    await eventually(async () => {
      expect(count("node.disconnected", await actions())).toBe(5);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const all = await actions();
    expect([count("node.connected", all), count("node.disconnected", all)]).toEqual([5, 5]);
    expect(count("node.replaced", all)).toBe(5);
    await evictDurableObject(hubStub(env));
  });

  it("keeps the socket working when the audit write fails", async () => {
    await env.DB.exec("ALTER TABLE audit_log RENAME TO audit_log_off");
    try {
      const connector = await connect();
      await connector.hello();
      const res = await hubStub(env).fetch("https://hub/state");
      expect(await res.json()).toMatchObject({ online: true });
    } finally {
      await env.DB.exec("ALTER TABLE audit_log_off RENAME TO audit_log");
    }
  });
});
