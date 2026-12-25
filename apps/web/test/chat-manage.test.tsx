import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatChanges, Conversation } from "@/lib/chat-api";
import type { Preset } from "@/lib/presets-api";
import { CHAT, TWO, message, setup } from "./chat-server";
import { apiError, json } from "./fake-api";
import { FakeResizeObserver, renderAt } from "./render";

// The chat list and the presets of the chat page.

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const chatCalled = (id: string, title: string, more: Partial<Conversation> = {}) => ({
  ...CHAT,
  id,
  title,
  ...more,
});
const sidebar = () => within(screen.getByRole("complementary", { name: "Your chats" }));
const titles = (section: string) =>
  within(sidebar().getByRole("region", { name: section }))
    .getAllByRole("link")
    .map((a) => a.textContent);
const loaded = () => screen.findByRole("complementary", { name: "Your chats" });
async function choose(title: string, item: string) {
  await loaded();
  const options = await sidebar().findByRole("button", { name: `Options for ${title}` });
  fireEvent.keyDown(options, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("the chat list", () => {
  it("shows pinned chats first, and more on request", async () => {
    setup({
      handlers: {
        "GET /api/conversations": ({ query }) =>
          query.cursor === "next"
            ? json({ pinned: [], items: [chatCalled("c3", "Old")], nextCursor: null })
            : json({
                pinned: [chatCalled("c2", "Best", { pinned: true })],
                items: [CHAT],
                nextCursor: "next",
              }),
      },
    });
    renderAt("/chat");
    await loaded();
    fireEvent.click(await sidebar().findByRole("button", { name: "Show more" }));
    await waitFor(() => {
      expect(titles("Chats")).toEqual(["Trip", "Old"]);
    });
    expect(titles("Pinned")).toEqual(["Best"]);
    expect(sidebar().queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("searches on the server once the owner stops typing", async () => {
    const { api } = setup({
      handlers: {
        "POST /api/conversations/search": ({ body }) =>
          json({
            items: (body as { query: string }).query === "gal" ? [chatCalled("c9", "Galle")] : [],
          }),
      },
    });
    renderAt("/chat");
    await loaded();
    const box = await sidebar().findByLabelText("Search your chats");
    for (const value of ["g", "ga", " gal "]) {
      fireEvent.change(box, { target: { value } });
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    }
    await waitFor(() => {
      expect(titles("Found")).toEqual(["Galle"]);
    });
    expect(sidebar().queryByRole("link", { name: "Trip" })).toBeNull();
    expect(api.called("POST /api/conversations/search").map((c) => c.body)).toEqual([
      { query: "gal" },
    ]);
    fireEvent.change(box, { target: { value: "zz" } });
    expect(await sidebar().findByText("No chat has this in its title.")).toBeDefined();
    fireEvent.change(box, { target: { value: "" } });
    expect(await sidebar().findByRole("link", { name: "Trip" })).toBeDefined();
  });

  it("pins and renames a chat", async () => {
    let chat = CHAT;
    const { api, server } = setup({
      messages: TWO,
      handlers: {
        "PATCH /api/conversations/c1": ({ body }) => {
          chat = { ...chat, ...(body as { title?: string; pinned?: boolean }) };
          server.chat = chat;
          return json(chat);
        },
        "GET /api/conversations": () =>
          json({
            pinned: chat.pinned ? [chat] : [],
            items: chat.pinned ? [] : [chat],
            nextCursor: null,
          }),
      },
    });
    renderAt("/chat/c1");
    await choose("Trip", "Pin");
    await waitFor(() => {
      expect(titles("Pinned")).toEqual(["Trip"]);
    });
    await choose("Trip", "Rename");
    const title = await screen.findByLabelText<HTMLInputElement>("Title");
    expect(title.value).toBe("Trip");
    fireEvent.change(title, { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Enter a title.")).toBeDefined();
    fireEvent.change(title, { target: { value: " South coast " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { name: "South coast" })).toBeDefined();
    expect(titles("Pinned")).toEqual(["South coast"]);
    await choose("South coast", "Unpin");
    await waitFor(() => {
      expect(titles("Chats")).toEqual(["South coast"]);
    });
    expect(api.called("PATCH /api/conversations/c1").map((c) => c.body)).toEqual([
      { pinned: true },
      { title: "South coast" },
      { pinned: false },
    ]);
  });

  it("deletes a chat after asking, and leaves it if it is open", async () => {
    let gone = false;
    const { api, stream } = setup({
      messages: TWO,
      handlers: {
        "DELETE /api/conversations/c1": () => {
          gone = true;
          return new Response(null, { status: 204 });
        },
        "GET /api/conversations": () =>
          json({ pinned: [], items: gone ? [] : [CHAT], nextCursor: null }),
      },
    });
    const view = renderAt("/chat/c1");
    fireEvent.click(await screen.findByRole("button", { name: "Regenerate" }));
    await stream.start("m9"); // an answer is being written
    await choose("Trip", "Delete");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(api.called("DELETE /api/conversations/c1")).toHaveLength(0);
    await choose("Trip", "Delete");
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Ask your model anything.")).toBeDefined();
    expect(view.path()).toBe("/chat");
    expect(stream.aborted).toBe(true);
    await waitFor(() => {
      expect(sidebar().queryByRole("link", { name: "Trip" })).toBeNull();
    });
    expect(screen.queryByText(/This chat does not exist/)).toBeNull();
  });

  it("stays in the open chat when another one is deleted, and shows a failure", async () => {
    let fail = true;
    setup({
      messages: TWO,
      handlers: {
        "GET /api/conversations": () =>
          json({ pinned: [], items: [CHAT, chatCalled("c2", "Other")], nextCursor: null }),
        "DELETE /api/conversations/c2": () =>
          fail ? apiError(500, "internal") : new Response(null, { status: 204 }),
      },
    });
    const view = renderAt("/chat/c1");
    await choose("Other", "Delete");
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByText(/Something went wrong on the server/)).toBeDefined();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(view.path()).toBe("/chat/c1");
  });

  it("opens over the page on a phone, and closes when a chat is chosen", async () => {
    setup({ messages: TWO });
    const view = renderAt("/chat");
    fireEvent.click(await screen.findByRole("button", { name: "Chats" }));
    const panel = within(await screen.findByRole("dialog", { name: "Your chats" }));
    fireEvent.click(await panel.findByRole("link", { name: "Trip" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(view.path()).toBe("/chat/c1");
  });
});

const TUTOR: Preset = {
  id: "p1",
  name: "Tutor",
  model: "qwen3:1.7b",
  systemPrompt: "Explain simply.",
  params: { temperature: 0.2 },
};
const LOST: Preset = { ...TUTOR, id: "p2", name: "Lost", model: "gone:1b" };

describe("presets", () => {
  const picker = () => screen.findByLabelText<HTMLSelectElement>("Preset");
  const modelPicker = () => screen.getByLabelText<HTMLSelectElement>("Model");
  const optionsOf = (select: HTMLSelectElement) => [...select.options].map((o) => o.text);

  it("start a chat with their model", async () => {
    const { server, api } = setup();
    server.presets = [LOST, TUTOR];
    renderAt("/chat");
    await waitFor(async () => {
      expect(optionsOf(await picker())).toEqual(["No preset", "Lost", "Tutor"]);
    });
    fireEvent.change(await picker(), { target: { value: "p1" } });
    expect(modelPicker().value).toBe("qwen3:1.7b");
    // A model that is not there is not chosen.
    fireEvent.change(await picker(), { target: { value: "p2" } });
    expect(modelPicker().value).toBe("qwen3:1.7b");
    const box = screen.getByLabelText("Message");
    fireEvent.change(box, { target: { value: "Hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => {
      expect(api.called("POST /api/conversations")[0]?.body).toEqual({
        model: "qwen3:1.7b",
        presetId: "p2",
      });
    });
  });

  it("change an open chat, and can be taken away", async () => {
    const { server, api } = setup({
      messages: TWO,
      handlers: {
        "PATCH /api/conversations/c1": ({ body }) => {
          const { model, presetId } = body as ChatChanges;
          server.chat = {
            ...server.chat,
            ...(model === undefined ? {} : { model }),
            ...(presetId === undefined ? {} : { presetId }),
          };
          return json(server.chat);
        },
      },
    });
    server.presets = [LOST, TUTOR];
    renderAt("/chat/c1");
    for (const [value, model] of [
      ["p2", "chat-default"],
      ["p1", "qwen3:1.7b"],
      ["", "qwen3:1.7b"],
    ] as const) {
      await waitFor(async () => {
        expect(optionsOf(await picker())).toContain("Tutor");
        expect((await picker()).disabled).toBe(false);
      });
      fireEvent.change(await picker(), { target: { value } });
      expect((await picker()).value).toBe(value);
      await waitFor(() => {
        expect([modelPicker().value, modelPicker().disabled]).toEqual([model, false]);
      });
      expect((await picker()).value).toBe(value);
    }
    expect(api.called("PATCH /api/conversations/c1").map((c) => c.body)).toEqual([
      { presetId: "p2" },
      { presetId: "p1", model: "qwen3:1.7b" },
      { presetId: null },
    ]);
  });

  it("are created, changed and deleted in a dialog", async () => {
    const { server, api } = setup({
      messages: [message("m1", "user", "Hi")],
      handlers: {
        "POST /api/presets": ({ body }) => {
          if (server.presets.length > 0) return apiError(409, "conflict");
          server.presets = [{ id: "p1", ...(body as Omit<Preset, "id">) }];
          return json(server.presets[0], 201);
        },
        "PATCH /api/presets/p1": ({ body }) => {
          server.presets = [{ id: "p1", ...(body as Omit<Preset, "id">) }];
          return json(server.presets[0]);
        },
        "DELETE /api/presets/p1": () => {
          server.presets = [];
          server.chat = { ...CHAT, presetId: null };
          return new Response(null, { status: 204 });
        },
      },
    });
    server.chat = { ...CHAT, presetId: "p1" };
    renderAt("/chat/c1");
    fireEvent.click(await screen.findByRole("button", { name: "Manage presets" }));
    expect(await screen.findByText("You have no presets yet.")).toBeDefined();
    const fill = (label: string, value: string) => {
      fireEvent.change(within(screen.getByRole("dialog")).getByLabelText(label), {
        target: { value },
      });
    };
    const press = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name }));
    };
    const FIELDS = {
      name: "Tutor",
      model: "chat-default",
      systemPrompt: "Explain simply.",
      params: { temperature: 0.2, max_tokens: 300, think: true },
    };

    press("New preset");
    press("Create");
    expect(screen.getByText("Enter a name.")).toBeDefined();
    fill("Name", "Tutor");
    fill("System prompt (optional)", "Explain simply.");
    fill("Temperature", "0,2");
    fill("Longest answer", "300");
    fill("Think before answering", "on");
    press("Create");
    fireEvent.click(await screen.findByRole("button", { name: "Edit Tutor" }));
    expect(api.called("POST /api/presets")[0]?.body).toEqual(FIELDS);

    fill("Name", "Teacher");
    fill("Temperature", "");
    press("Save");
    fireEvent.click(await screen.findByRole("button", { name: "Delete Teacher" }));
    expect(api.called("PATCH /api/presets/p1")[0]?.body).toEqual({
      ...FIELDS,
      name: "Teacher",
      params: { max_tokens: 300, think: true },
    });
    const ask = within(await screen.findByRole("alertdialog"));
    fireEvent.click(ask.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("You have no presets yet.")).toBeDefined();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(async () => {
      expect((await picker()).value).toBe("");
    });
  });

  it("keep what was typed when the server refuses them", async () => {
    const { server } = setup({
      handlers: { "POST /api/presets": () => apiError(409, "conflict") },
    });
    server.presets = [TUTOR];
    renderAt("/chat");
    fireEvent.click(await screen.findByRole("button", { name: "Manage presets" }));
    fireEvent.click(await screen.findByRole("button", { name: "New preset" }));
    const name = screen.getByLabelText<HTMLInputElement>("Name");
    fireEvent.change(name, { target: { value: "Tutor" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("conflict message")).toBeDefined();
    expect(name.value).toBe("Tutor");
  });

  it("do not stop the page when they cannot be loaded", async () => {
    setup({ messages: TWO, handlers: { "GET /api/presets": () => apiError(500, "internal") } });
    renderAt("/chat/c1");
    expect(optionsOf(await picker())).toEqual(["No preset"]);
    fireEvent.click(screen.getByRole("button", { name: "Manage presets" }));
    expect(await screen.findByText(/Something went wrong on the server/)).toBeDefined();
  });
});
