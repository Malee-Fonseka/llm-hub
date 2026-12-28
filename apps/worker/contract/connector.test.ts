import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  contentLine,
  finalLine,
  startFakeOllama,
  writeLines,
  type FakeOllama,
} from "../../connector/test/fake-ollama.js";
import { MODEL, startHub } from "./harness.js";
import { startConnector } from "./real-connector.js";

// Everything of llm-hub but the graphics card: the OpenAI SDK, the hub, the connector's program, and a stand-in for
// Ollama. The other tests here have a stand-in for the connector (fake-node.ts).

let hub: Awaited<ReturnType<typeof startHub>>;
let ollama: FakeOllama;
let connector: ReturnType<typeof startConnector>;
let openai: OpenAI;

beforeAll(async () => {
  [hub, ollama] = await Promise.all([startHub(), startFakeOllama()]);
  const { key } = await hub.createKey();
  openai = new OpenAI({ apiKey: key, baseURL: new URL("/v1", hub.url).href, maxRetries: 0 });
  connector = startConnector(hub.url, hub.nodeToken, ollama.url);
  await vi.waitFor(() => {
    expect(connector.logins(), connector.output()).toBe(1);
  }, 20_000);
}, 60_000);
afterAll(async () => {
  await connector.stop();
  await ollama.close();
  await hub.close();
});

const question = {
  model: MODEL,
  messages: [{ role: "user" as const, content: "PROMPT-TEXT" }],
};

it("answers, with what Ollama has counted", async () => {
  ollama.chat = ({ response }) =>
    writeLines(response, [contentLine("ANSWER"), contentLine("-TEXT"), finalLine()]);
  const { choices, usage } = await openai.chat.completions.create(question);
  expect(choices[0]).toMatchObject({
    finish_reason: "stop",
    message: { content: "ANSWER-TEXT" },
  });
  expect(usage).toEqual({ prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 });
  expect(ollama.chatBodies.at(-1)).toMatchObject({
    model: MODEL,
    messages: [{ role: "user", content: "PROMPT-TEXT" }],
  });
});

it("streams while the model still writes, and stops it when the client leaves", async () => {
  let stopped = false;
  ollama.chat = async ({ response, aborted }) => {
    void aborted.then(() => {
      stopped = true;
    });
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    // It goes on writing: workerd on Windows notices a lost client only then (found in task 3.5).
    while (!response.destroyed) {
      response.write(`${JSON.stringify(contentLine("word "))}\n`);
      await sleep(20);
    }
  };
  const stream = await openai.chat.completions.create({ ...question, stream: true });
  let text = "";
  for await (const { choices } of stream) {
    text += choices[0]?.delta.content ?? "";
    if (text.length > 50) break; // the SDK aborts the request
  }
  expect(text).toMatch(/^(word )+$/);
  await vi.waitFor(() => {
    expect(stopped).toBe(true);
  }, 5_000);
});
