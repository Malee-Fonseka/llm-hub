import { afterAll, beforeAll, expect, it } from "vitest";
import { FakeNode } from "./fake-node.js";
import { ALIAS, startWorker } from "./harness.js";

// Task 11.2: a PC that offers two requests at once, behind the real Worker.

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
}, 60_000);
afterAll(() => worker.close());

it("streams two answers at the same time", async () => {
  const node = await FakeNode.connect(worker.url, worker.nodeToken, 2);
  const { key } = await worker.createKey();
  const ask = async () => {
    const response = await fetch(new URL("/v1/chat/completions", worker.url), {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ALIAS,
        messages: [{ role: "user", content: "PROMPT-TEXT" }],
        stream: true,
      }),
    });
    expect(response.status).toBe(200);
    if (response.body === null) throw new Error("no body");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    return {
      /** Reads until the text is there. */
      until: async (part: string) => {
        while (!text.includes(part)) {
          const { value, done } = await reader.read();
          if (done) throw new Error("the answer ended early");
          text += value;
        }
        return text;
      },
    };
  };

  // Neither ends before both have started: the second does not wait in the queue.
  const asked = [ask()];
  const a = await node.nextRequest();
  asked.push(ask());
  const b = await node.nextRequest();
  node.delta(a.id, "A1-TEXT");
  node.delta(b.id, "B1-TEXT");
  const [first, second] = await Promise.all(asked);
  await first?.until("A1-TEXT");
  await second?.until("B1-TEXT");
  node.delta(a.id, "A2-TEXT");
  await first?.until("A2-TEXT");
  node.delta(b.id, "B2-TEXT");
  await second?.until("B2-TEXT");
  node.done(b.id);
  expect(await second?.until("[DONE]")).not.toMatch(/A\d-TEXT/);
  node.done(a.id);
  expect(await first?.until("[DONE]")).not.toMatch(/B\d-TEXT/);
  await node.close();
}, 20_000);
