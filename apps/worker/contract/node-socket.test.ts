import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeNode } from "./fake-node.js";
import { startHub } from "./harness.js";

// The connector's socket over a real connection. Tests inside workerd cannot see a missing close
// answer, because both ends of their socket are in the same runtime.

let hub: Awaited<ReturnType<typeof startHub>>;

beforeAll(async () => {
  hub = await startHub();
}, 60_000);
afterAll(() => hub.close());

describe("closing the connector socket", () => {
  it("is confirmed by the hub, so a stopping connector can exit at once", async () => {
    const node = await FakeNode.connect(hub.url, hub.nodeToken);
    expect(await node.close(1000)).toBe(1000);
  });

  it("is confirmed with the connector's own code", async () => {
    const node = await FakeNode.connect(hub.url, hub.nodeToken);
    expect(await node.close(4400)).toBe(4400);
  });
});
