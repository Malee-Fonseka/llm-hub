import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "./chat-server";
import { json } from "./fake-api";
import { fullServer } from "./full-server";
import { FakeResizeObserver, openDialog, renderAt } from "./render";

// Where the keyboard focus goes when the page changes under it.

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Uses it as a keyboard does. */
const press = (element: HTMLElement) => {
  element.focus();
  fireEvent.click(element);
};
const focused = (element: () => HTMLElement) =>
  waitFor(() => {
    expect(document.activeElement).toBe(element());
  });
const main = () => screen.getByRole("main");
const noDialog = () =>
  waitFor(() => {
    expect(openDialog()).toBeNull();
  });
/** Radix gives the focus back a moment after the dialog has gone. */
const later = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe("page changes", () => {
  it("start with a link that skips the navigation", async () => {
    fullServer();
    const view = renderAt("/settings");
    const skip = await screen.findByRole("link", { name: "Skip to content" });
    expect(document.querySelector("a, button, input, [tabindex='0']")).toBe(skip);
    press(skip);
    expect(document.activeElement).toBe(main());
    expect(view.router.state.location.hash).toBe("");
  });

  it("move a lost focus to the new page, and leave the rest alone", async () => {
    fullServer();
    renderAt("/apps");
    const link = await screen.findByRole("link", { name: "Notes script" });
    expect(document.activeElement).toBe(document.body); // nothing moves on the first page
    press(link);
    await screen.findByRole("heading", { name: "Notes script" });
    await focused(main);

    const models = screen.getByRole("link", { name: "Models" });
    press(models);
    await screen.findByRole("switch", { name: "Expose gemma3:1b" });
    expect(document.activeElement).toBe(models);
  });

  it("do not take the focus from the message box, when a new chat gets its address", async () => {
    const { stream } = setup();
    const view = renderAt("/chat");
    const box = await screen.findByLabelText("Message");
    box.focus();
    fireEvent.change(box, { target: { value: "Hello" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => {
      expect(view.path()).toBe("/chat/c1");
    });
    expect(document.activeElement).toBe(box);
    await stream.start("m2");
    await stream.send("delta", { content: "Hi" });
    expect(document.activeElement).toBe(box);
  });
});

describe("after deleting something", () => {
  it("goes to the page when the button has gone too", async () => {
    let aliases = [{ alias: "chat-default", modelName: "qwen3:1.7b" }];
    fullServer({
      handlers: {
        "GET /api/aliases": () => json({ items: aliases, nextCursor: null }),
        "DELETE /api/aliases/chat-default": () => {
          aliases = [];
          return new Response(null, { status: 204 });
        },
      },
    });
    renderAt("/models");
    press(await screen.findByRole("button", { name: "Delete chat-default" }));
    press(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await noDialog();
    await focused(main);
    expect(screen.getByText("No aliases yet.")).toBeDefined();
  });

  it("goes to the dialog below, if there is one", async () => {
    let gone = false;
    const preset = { id: "p1", name: "Short", model: "x", systemPrompt: null, params: {} };
    fullServer({
      handlers: {
        "GET /api/presets": () =>
          json({
            items: gone ? [] : [{ ...preset, createdAt: 1, updatedAt: 1 }],
            nextCursor: null,
          }),
        "DELETE /api/presets/p1": () => {
          gone = true;
          return new Response(null, { status: 204 });
        },
      },
    });
    renderAt("/chat");
    const manage = await screen.findByRole("button", { name: "Manage presets" });
    press(manage);
    press(await screen.findByRole("button", { name: "Delete Short" }));
    press(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    const presets = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(presets.contains(document.activeElement)).toBe(true);
    });
    fireEvent.keyDown(presets, { key: "Escape" });
    await focused(() => manage);
  });

  it("leaves no lost focus in the chat list, whose dialogs open from a menu", async () => {
    let chats = [
      { id: "c1", title: "Trip", model: "m", presetId: null, pinned: false, updatedAt: 1 },
    ];
    fullServer({
      handlers: {
        "GET /api/conversations": async () => {
          // The dialog must wait for the list: the row and its button go with the answer.
          if (chats.length === 0) await new Promise((resolve) => setTimeout(resolve, 100));
          return json({ pinned: [], items: chats, nextCursor: null });
        },
        "DELETE /api/conversations/c1": () => {
          chats = [];
          return new Response(null, { status: 204 });
        },
      },
    });
    renderAt("/chat");
    const options = await screen.findByRole("button", { name: "Options for Trip" });
    const open = async (item: string) => {
      options.focus();
      fireEvent.keyDown(options, { key: "Enter" });
      press(await screen.findByRole("menuitem", { name: item }));
    };
    await open("Rename");
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    await noDialog();
    await later();
    expect(document.activeElement).toBe(options);

    await open("Delete");
    press(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await noDialog();
    await later();
    await focused(main);
    expect(await screen.findByText("No chats yet.")).toBeDefined();
  });
});
