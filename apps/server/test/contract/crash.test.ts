import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startFakeOllama, type FakeOllama } from "../../../connector/test/fake-ollama.js";
import { MODEL, startHub } from "../../../worker/contract/harness.js";
import { startConnector } from "../../../worker/contract/real-connector.js";

// Only the container has one process that can die (phase 13: a restart loses nothing but running requests).

let hub: Awaited<ReturnType<typeof startHub>>;
let ollama: FakeOllama;
let connector: ReturnType<typeof startConnector>;
beforeAll(async () => {
  [hub, ollama] = await Promise.all([startHub(), startFakeOllama()]);
  connector = startConnector(hub.url, hub.nodeToken, ollama.url);
}, 60_000);
afterAll(async () => {
  await connector.stop();
  await ollama.close();
  await hub.close();
});

it("the program is killed and started again: the PC comes back by itself, and nothing is lost", async () => {
  const headers = await hub.signIn();
  const { key } = await hub.createKey();
  const call = (path: string, more: Record<string, string>, body?: object) =>
    fetch(new URL(path, hub.url), {
      headers: { "Content-Type": "application/json", ...more },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
  const ask = () =>
    call(
      "/v1/chat/completions",
      { Authorization: `Bearer ${key}` },
      { model: MODEL, messages: [{ role: "user", content: "PROMPT-TEXT" }] },
    );
  const loggedIn = (times: number) =>
    vi.waitFor(() => {
      expect(connector.logins(), connector.output()).toBe(times);
    }, 15_000);

  await loggedIn(1);
  const chat = (await (await call("/api/conversations", headers, { model: MODEL })).json()) as {
    id: string;
  };
  const written = await call(`/api/conversations/${chat.id}/messages`, headers, {
    content: "PROMPT-TEXT",
  });
  expect(await written.text()).toContain("Hel");

  // One answer is running when it happens.
  let asked = false;
  const { chat: answers } = ollama;
  ollama.chat = () => {
    asked = true;
  };
  const running = ask().then(
    ({ status }) => status,
    () => "broken off",
  );
  await vi.waitFor(() => {
    expect(asked).toBe(true);
  }, 5_000);
  await hub.crash?.();
  expect(await running).toBe("broken off");
  ollama.chat = answers;

  await loggedIn(2);
  expect((await ask()).status).toBe(200);
  const kept = await (await call(`/api/conversations/${chat.id}`, headers)).text();
  expect(kept).toContain("PROMPT-TEXT");
  expect(kept).toContain("Hello");
}, 40_000);
