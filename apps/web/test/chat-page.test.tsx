import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { message, model, setup, CHAT, TWO } from "./chat-server";
import { apiError, json } from "./fake-api";
import { renderAt } from "./render";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const box = () => screen.findByLabelText<HTMLTextAreaElement>("Message");
async function send(text: string) {
  const input = await box();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}
const chat = () => screen.getByRole("region", { name: "Chat" });
/** What a screen reader is told about the answer. */
const told = () => chat().querySelector("p.sr-only[role=status]")?.textContent;
/** The texts in the chat: questions as typed, answers as formatted. */
const shown = () =>
  [...chat().querySelectorAll("div.whitespace-pre-wrap, .markdown")].map((e) => e.textContent);

describe("a chat", () => {
  it("shows its messages, with statistics and notes", async () => {
    setup({
      messages: [
        ...TWO,
        message("m3", "user", "And then?"),
        message("m4", "assistant", "Galle", {
          reasoning: "They like the sea",
          truncated: true,
          stats: { errorCode: null, completionTokens: 120, tokensPerSec: 38.2 },
        }),
      ],
    });
    renderAt("/chat/c1");
    expect(await screen.findByRole("heading", { name: "Trip" })).toBeDefined();
    expect(shown()).toEqual(["Where to?", "Kandy", "And then?", "Galle"]);
    expect(screen.getByText("They like the sea").closest("details")?.open).toBe(false);
    expect(screen.getByText("qwen3:1.7b · 120 tokens · 38 tokens/s")).toBeDefined();
    expect(screen.getByText(/oldest messages did not fit/)).toBeDefined();
    // Only the last answer can be written again, and only the last question changed.
    expect(screen.getAllByRole("button", { name: "Regenerate" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
    const list = screen.getByRole("complementary", { name: "Your chats" });
    expect((await within(list).findByRole("link", { name: "Trip" })).getAttribute("href")).toBe(
      "/chat/c1",
    );
  });

  it("says why an answer is missing", async () => {
    const { server } = setup({
      messages: [
        message("m1", "user", "a"),
        message("m2", "assistant", "", {
          status: "error",
          stats: { errorCode: "node_disconnected", completionTokens: null, tokensPerSec: null },
        }),
        message("m3", "user", "b"),
        message("m4", "assistant", ""),
        message("m5", "user", "c"),
        message("m6", "assistant", "Par", { status: "cancelled" }),
      ],
    });
    const view = renderAt("/chat/c1");
    expect(await screen.findByText("The answer failed. Your PC went offline.")).toBeDefined();
    expect(screen.getByText("Stopped.")).toBeDefined();
    expect(screen.getByText("The model gave no answer.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
    server.messages = [message("m1", "user", "a")];
    await act(() => view.queryClient.invalidateQueries());
    expect(await screen.findByText("No answer yet.")).toBeDefined();
  });

  it("loads older messages on request, and says when it does not exist", async () => {
    const old = [message("m0", "user", "old")];
    const { api } = setup({
      handlers: {
        "GET /api/conversations/c1": ({ query }) =>
          query.cursor === "m1"
            ? json({ conversation: CHAT, messages: old, nextCursor: null })
            : json({ conversation: CHAT, messages: TWO, nextCursor: "m1" }),
      },
    });
    renderAt("/chat/c1");
    fireEvent.click(await screen.findByRole("button", { name: "Show older messages" }));
    await waitFor(() => {
      expect(shown()).toEqual(["old", "Where to?", "Kandy"]);
    });
    expect(screen.queryByRole("button", { name: "Show older messages" })).toBeNull();
    expect(api.called("GET /api/conversations/c1")).toHaveLength(2);
    cleanup();
    renderAt("/chat/gone");
    expect(await screen.findByText(/This chat does not exist/)).toBeDefined();
  });
});

describe("sending", () => {
  it("creates the chat with the first message and shows the answer as it is written", async () => {
    const { server, stream, api } = setup();
    const view = renderAt("/chat");
    expect(await screen.findByText("Ask your model anything.")).toBeDefined();
    expect(api.called("POST /api/conversations")).toHaveLength(0);
    const text = "  Hello\n there ";
    await send(text);
    expect(await screen.findByText("Waiting for your PC…")).toBeDefined();
    await waitFor(() => {
      expect(view.path()).toBe("/chat/c1");
    });
    expect(api.called("POST /api/conversations").map((c) => c.body)).toEqual([
      { model: "chat-default" },
    ]);
    expect(api.called("POST /api/conversations/c1/messages").map((c) => c.body)).toEqual([
      { content: text },
    ]);
    expect((await box()).value).toBe("");
    await stream.start("m2", true);
    expect(await screen.findByText("Starting…")).toBeDefined();
    await stream.send("delta", { reasoning: "Hm" });
    expect(await screen.findByText("Thinking…")).toBeDefined();
    await stream.send("delta", { content: "**Hi" });
    await stream.send("delta", { content: "** you" });
    await waitFor(() => {
      expect(shown()).toEqual([text, "Hi you"]);
    });
    expect(screen.getByText(/oldest messages did not fit/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(told()).toBe(""); // not every word

    // The stored chat takes over, with the ids and statistics.
    server.messages = [
      message("m1", "user", text),
      message("m2", "assistant", "**Hi** you", { reasoning: "Hm" }),
    ];
    await stream.done();
    expect(await screen.findByRole("button", { name: "Regenerate" })).toBeDefined();
    expect(shown()).toEqual([text, "Hi you"]);
    expect(told()).toBe("Answer finished.");

    // The model's title comes some seconds later.
    server.chat = { ...CHAT, title: "Greeting" };
    expect(await screen.findByRole("heading", { name: "Greeting" })).toBeDefined();
  });

  it("waits until the answer is stored", async () => {
    const { server, stream, api } = setup({ messages: TWO });
    renderAt("/chat/c1");
    await send("More");
    await stream.start("m4");
    await stream.send("delta", { content: "Late" });
    await stream.done();
    server.messages = [...TWO, message("m3", "user", "More")]; // the question is there first
    const reads = api.called("GET /api/conversations/c1").length;
    await waitFor(() => {
      expect(api.called("GET /api/conversations/c1").length).toBeGreaterThan(reads + 1);
    });
    expect(shown()).toEqual(["Where to?", "Kandy", "More", "Late"]);
    server.messages = [...server.messages, message("m4", "assistant", "Late")];
    expect(await screen.findByRole("button", { name: "Regenerate" })).toBeDefined();
    expect(shown()).toEqual(["Where to?", "Kandy", "More", "Late"]);
  });

  it("keeps the end in view, unless the owner scrolls up", async () => {
    let [height, top] = [2_000, 0];
    const end = () => height - window.innerHeight;
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(() => height);
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => top);
    Element.prototype.scrollIntoView = () => {
      top = end();
    };
    const { stream } = setup({ messages: TWO });
    renderAt("/chat/c1");
    await send("Count");
    await stream.start("m4");
    const write = async (text: string) => {
      height += 1_000;
      await stream.send("delta", { content: ` ${text}` });
      await screen.findByText(new RegExp(`${text}$`));
    };
    await write("one");
    expect(top).toBe(end());
    // No scroll event: the browser sends it after the next text.
    top = 100;
    await write("two");
    await write("three");
    expect(top).toBe(100);
    top = end();
    await write("four");
    expect(top).toBe(end());
    vi.restoreAllMocks();
  });

  it("stops, and keeps what was written", async () => {
    const { server, stream } = setup({ messages: TWO });
    renderAt("/chat/c1");
    await send("Count");
    await stream.start("m4");
    await stream.send("delta", { content: "1, 2" });
    await screen.findByText("1, 2");
    server.messages = [
      ...TWO,
      message("m3", "user", "Count"),
      message("m4", "assistant", "1, 2", { status: "cancelled" }),
    ];
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stream.aborted).toBe(true);
    expect(await screen.findByText("Stopped.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(told()).toBe("Answer stopped.");
  });

  it.each(["New chat", "Settings"])("stops when the owner goes to %s", async (leave) => {
    const { stream } = setup({ messages: TWO });
    renderAt("/chat/c1");
    await send("Count");
    await stream.start("m4");
    // "New chat" is there twice: above the page on a phone.
    fireEvent.click(screen.getAllByRole("link", { name: leave })[0] ?? document.body);
    await waitFor(() => {
      expect(stream.aborted).toBe(true);
    });
    if (leave === "New chat") {
      expect(await screen.findByText("Ask your model anything.")).toBeDefined();
      expect(shown()).toEqual([]);
      expect(screen.getByRole("button", { name: "Send" })).toBeDefined();
    }
  });

  it("keeps the text when the server did not take it", async () => {
    setup({
      messages: TWO,
      handlers: { "POST /api/conversations/c1/messages": () => apiError(404, "model_not_found") },
    });
    renderAt("/chat/c1");
    await send("Where to?"); // the same as before
    expect(await screen.findByText("This model cannot be used. Choose another one.")).toBeDefined();
    await waitFor(async () => {
      expect((await box()).value).toBe("Where to?");
    });
    expect(shown()).toEqual(["Where to?", "Kandy"]);
  });

  it("offers to try again when the PC went away just then", async () => {
    const { server, api } = setup({
      messages: TWO,
      handlers: {
        "POST /api/conversations/c1/messages": () => {
          server.messages = [...TWO, message("m3", "user", "More")];
          return apiError(503, "node_offline");
        },
      },
    });
    renderAt("/chat/c1");
    await send("More");
    expect(await screen.findByText("Your PC is offline.")).toBeDefined();
    expect((await box()).value).toBe("");
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(api.called("POST /api/conversations/c1/regenerate")).toHaveLength(1);
    });
    expect(shown()).toEqual(["Where to?", "Kandy", "More"]);
    expect(screen.queryByText("Your PC is offline.")).toBeNull();
  });

  it("shows a lost connection and keeps what was written", async () => {
    const { stream } = setup({ messages: TWO });
    renderAt("/chat/c1");
    await send("More");
    await stream.start("m4");
    await stream.send("delta", { content: "Half" });
    stream.drop();
    const lost = await screen.findByText(/The connection was lost/, {}, { timeout: 6_000 });
    expect(lost).toBeDefined();
    expect(shown()).toEqual(["Where to?", "Kandy", "More", "Half"]);
    expect(screen.getByRole("button", { name: "Send" })).toBeDefined();
  }, 10_000);

  it.each([
    [{ online: false, paused: false }, /Your PC is offline/],
    [{ online: true, paused: true }, /Your PC is paused/],
  ])("waits while the PC is %j, and keeps the text", async (node, text) => {
    const { api } = setup({ messages: TWO, node });
    renderAt("/chat/c1");
    expect(await screen.findByText(text)).toBeDefined();
    await send("Later");
    expect(api.called("POST /api/conversations/c1/messages")).toHaveLength(0);
    expect((await box()).value).toBe("Later");
    expect(screen.queryByRole("button", { name: "Regenerate" })).toBeNull();
  });

  it("uses Enter to send, but not with Shift, a word list or a touch keyboard", async () => {
    const { api } = setup({ messages: TWO });
    renderAt("/chat/c1");
    const input = await box();
    const sent = () => api.called("POST /api/conversations/c1/messages").length;
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent()).toBe(0);
    fireEvent.change(input, { target: { value: "x".repeat(32_005) } });
    expect(screen.getByText("5 characters too long.")).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(sent()).toBe(1);
    });
  });
});

describe("changing the end of a chat", () => {
  it("writes the last answer again in its place", async () => {
    const { server, stream, api } = setup({ messages: TWO });
    renderAt("/chat/c1");
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate" }));
    await stream.start("m5");
    await stream.send("delta", { content: "Galle" });
    await waitFor(() => {
      expect(shown()).toEqual(["Where to?", "Galle"]);
    });
    expect(api.called("POST /api/conversations/c1/regenerate")[0]?.body).toEqual({});
    server.messages = [message("m1", "user", "Where to?"), message("m5", "assistant", "Galle")];
    await stream.done();
    expect(await screen.findByRole("button", { name: "Regenerate" })).toBeDefined();
    expect(shown()).toEqual(["Where to?", "Galle"]);
  });

  it("keeps the old answer when the new one failed", async () => {
    const { stream } = setup({ messages: TWO });
    renderAt("/chat/c1");
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate" }));
    await stream.start("m5");
    await stream.send("error", { code: "timeout", message: "x" });
    expect(await screen.findByText("The model took too long.")).toBeDefined();
    expect(shown()).toEqual(["Where to?", "Kandy"]);
    expect(told()).toBe(""); // the message above is read out by itself
  });

  it("edits the last question, and keeps the text when that fails", async () => {
    let fail = true;
    const { server, stream, api } = setup({
      messages: TWO,
      handlers: {
        "POST /api/conversations/c1/edit-last": (call) =>
          fail ? apiError(503, "queue_full") : stream.handler(call),
      },
    });
    renderAt("/chat/c1");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const input = () => screen.findByLabelText<HTMLTextAreaElement>("Edit your message");
    const save = () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and ask again" }));
    };
    expect((await input()).value).toBe("Where to?");
    fireEvent.change(await input(), { target: { value: "Where to go?" } });
    save();
    expect(await screen.findByText("Your PC is too busy.")).toBeDefined();
    expect((await input()).value).toBe("Where to go?");
    expect((await box()).value).toBe("");

    fail = false;
    save();
    await stream.start("m9");
    await stream.send("delta", { content: "Ella" });
    await waitFor(() => {
      expect(shown()).toEqual(["Where to go?", "Ella"]);
    });
    expect(api.called("POST /api/conversations/c1/edit-last")[1]?.body).toEqual({
      content: "Where to go?",
    });
    server.messages = [message("m8", "user", "Where to go?"), message("m9", "assistant", "Ella")];
    await stream.done();
    await screen.findByRole("button", { name: "Regenerate" });
    expect(shown()).toEqual(["Where to go?", "Ella"]);
  });
});

describe("the model of a chat", () => {
  const picker = () => screen.findByLabelText<HTMLSelectElement>("Model");

  it("is an alias or an exposed model, and changes for the whole chat", async () => {
    const { server, api } = setup({
      messages: TWO,
      handlers: {
        "PATCH /api/conversations/c1": () => {
          server.chat = { ...CHAT, model: "qwen3:1.7b" };
          return json(server.chat);
        },
      },
    });
    renderAt("/chat/c1");
    const select = await picker();
    expect([...select.options].map((o) => o.value)).toEqual(["chat-default", "qwen3:1.7b"]);
    expect(select.value).toBe("chat-default");
    fireEvent.change(select, { target: { value: "qwen3:1.7b" } });
    await waitFor(() => {
      expect(api.called("PATCH /api/conversations/c1")[0]?.body).toEqual({ model: "qwen3:1.7b" });
    });
    await waitFor(() => {
      const now = screen.getByLabelText<HTMLSelectElement>("Model");
      expect([now.value, now.disabled]).toEqual(["qwen3:1.7b", false]);
    });
  });

  it("is chosen before the first message", async () => {
    const { api } = setup();
    renderAt("/chat");
    fireEvent.change(await picker(), { target: { value: "qwen3:1.7b" } });
    await send("Hi");
    await waitFor(() => {
      expect(api.called("POST /api/conversations")[0]?.body).toEqual({ model: "qwen3:1.7b" });
    });
  });

  it("can be missing", async () => {
    const { server } = setup({ messages: TWO });
    server.chat = { ...CHAT, model: "gone:1b" };
    renderAt("/chat/c1");
    expect(await screen.findByText("gone:1b (not available)")).toBeDefined();
    cleanup();
    setup({ models: [model("hidden:1b", { exposed: false })] });
    renderAt("/chat");
    expect(await screen.findByText(/No model can be used yet/)).toBeDefined();
  });
});
