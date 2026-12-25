import { once } from "node:events";
import { request, type IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeNode } from "./fake-node.js";
import { MODEL, startWorker } from "./harness.js";

// The owner presses Stop, or closes the page, while the model says nothing. The runtime notices that
// only when it writes to a real connection, so tests inside workerd cannot see it.

let worker: Awaited<ReturnType<typeof startWorker>>;
let headers: Record<string, string>;
let node: FakeNode;

beforeAll(async () => {
  worker = await startWorker();
  headers = await worker.signIn();
}, 60_000);
afterAll(() => worker.close());

beforeEach(async () => {
  node = await FakeNode.connect(worker.url, worker.nodeToken);
});
afterEach(() => node.drop());

/** Asks like the page does, in a new chat and on a connection of its own; returns once the stream is open. */
async function ask(content: string) {
  const created = await fetch(new URL("/api/conversations", worker.url), {
    method: "POST",
    headers,
    body: JSON.stringify({ model: MODEL }),
  });
  expect(created.status).toBe(201);
  const { id } = await created.json<{ id: string }>();
  const call = request(new URL(`/api/conversations/${id}/messages`, worker.url).href, {
    method: "POST",
    agent: false,
    headers,
  });
  call.on("error", () => undefined); // `stop` breaks the connection
  call.end(JSON.stringify({ content }));
  const [res] = (await once(call, "response")) as [IncomingMessage];
  expect(res.statusCode).toBe(200);
  res.on("error", () => undefined);
  res.resume();
  return { stop: () => call.destroy() };
}

describe("stopping an answer while the model is silent", () => {
  it.each([
    ["before its first word", []],
    ["after some words", ["One ", "two "]],
  ])("reaches the PC %s", async (_when, words) => {
    const page = await ask("Hi");
    const { id } = await node.nextRequest();
    for (const word of words) node.delta(id, word);
    await sleep(100);
    page.stop();
    const stopped = Date.now();
    expect((await node.next("inference.cancel")).id).toBe(id);
    expect(Date.now() - stopped).toBeLessThan(5_000); // about 2 s
  });

  it("takes a waiting question out of the queue", async () => {
    await ask("first");
    const first = await node.nextRequest();
    const second = await ask("second");
    second.stop();
    await sleep(5_000);
    await ask("third");
    node.done(first.id);
    const next = await node.nextRequest();
    expect(next.payload.messages).toMatchObject([{ content: "third" }]);
    node.done(next.id);
  });
});
