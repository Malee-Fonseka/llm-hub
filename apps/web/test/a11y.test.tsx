import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FULL, PENDING_ENROLL, PENDING_VERIFY, apiError, fakeApi, json, meAs } from "./fake-api";
import { brokenServer, fullServer } from "./full-server";
import { FakeResizeObserver, openDialog, renderAt } from "./render";

// Every page through axe, which finds missing names, wrong roles and the like. It cannot see colours
// here: contrast.test.ts calculates those.

beforeEach(() => {
  document.documentElement.lang = "en"; // as in index.html
  document.title = "";
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null); // nor this
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What axe finds, as `rule: element`. */
async function problems(): Promise<string[]> {
  const { violations } = await axe.run(document, {
    rules: { "color-contrast": { enabled: false } },
    resultTypes: ["violations"],
  });
  return violations.flatMap(({ id, nodes }) => nodes.map((node) => `${id}: ${node.html}`));
}
const settled = () =>
  waitFor(() => {
    expect(screen.queryAllByText("Loading…")).toEqual([]);
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

const PAGES = [
  ["/", "Dashboard"],
  ["/apps", "Applications"],
  ["/apps/a1", "Application"],
  ["/models", "Models"],
  ["/logs", "Logs"],
  ["/logs/security", "Security log"],
  ["/logs/changes", "Changes log"],
  ["/logs/pc", "PC log"],
  ["/chat", "Chat"],
  ["/chat/c1", "Chat"],
  ["/settings", "Settings"],
  ["/no/such/page", "Page not found"],
] as const;

describe("every page", () => {
  it.each(PAGES)("is accessible and has a title: %s", async (path, title) => {
    fullServer();
    renderAt(path);
    await settled();
    expect(document.title).toBe(`${title} · llm-hub`);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.queryAllByRole("alert")).toEqual([]);
    expect(await problems()).toEqual([]);
  });

  it.each(PAGES)("is accessible with nothing in it: %s", async (path) => {
    fullServer({ empty: true });
    renderAt(path);
    await settled();
    expect(await problems()).toEqual([]);
  });

  it.each(PAGES)("keeps its heading when nothing can be loaded: %s", async (path) => {
    vi.stubGlobal("fetch", undefined);
    brokenServer();
    renderAt(path);
    await settled();
    expect(await problems()).toEqual([]);
  });
});

describe("the login pages", () => {
  it.each([
    ["/login", null, "Log in"],
    ["/login/enroll", PENDING_ENROLL, "Set up two-factor sign-in"],
    ["/login/verify", PENDING_VERIFY, "Two-factor check"],
  ])("are accessible: %s", async (path, me, title) => {
    fakeApi({ "GET /api/auth/me": meAs(me) });
    renderAt(path);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeDefined();
    expect(document.title).toBe(`${title} · llm-hub`);
    expect(within(screen.getByRole("main")).getByRole("heading", { name: title })).toBeDefined();
    expect(await problems()).toEqual([]);
  });

  it.each(["/", "/login", "/login/enroll", "/login/verify"])(
    "say that the server cannot be reached: %s",
    async (path) => {
      let up = false;
      fakeApi({
        "GET /api/auth/me": () => (up ? json(FULL) : apiError(500, "internal")),
      });
      renderAt(path);
      const main = within(await screen.findByRole("main"));
      expect(main.getByRole("heading", { level: 1, name: "llm-hub" })).toBeDefined();
      expect(await problems()).toEqual([]);
      up = true;
      fireEvent.click(main.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("navigation", { name: "Main" })).toBeDefined();
    },
  );
});

describe("the aliases on the Models page", () => {
  it("are accessible when there are none, folded and open", async () => {
    fullServer({ handlers: { "GET /api/aliases": () => json({ items: [], nextCursor: null }) } });
    renderAt("/models");
    await settled();
    expect(await problems()).toEqual([]);
    fireEvent.click(await screen.findByText("Aliases"));
    expect(screen.getByText("No aliases yet.").closest("details")?.open).toBe(true);
    expect(await problems()).toEqual([]);
  });
});

describe("dialogs", () => {
  it.each([
    ["/apps", "New application"],
    ["/apps/a1", "Edit"],
    ["/apps/a2", "Delete"],
    ["/apps/a1", "New API key"],
    ["/apps/a1", "Edit laptop"],
    ["/apps/a1", "Revoke laptop"],
    ["/models", "Download model"],
    ["/models", "Settings for gemma3:1b"],
    ["/models", "Delete gemma3:1b"],
    ["/models", "Delete qwen3:1.7b"],
    ["/models", "New alias"],
    ["/models", "Delete chat-default"],
    ["/chat", "Manage presets"],
    ["/chat", "Chats"],
  ])("are accessible, and give the focus back: %s, %s", async (path, name) => {
    fullServer();
    renderAt(path);
    await settled();
    const button = await screen.findByRole("button", { name });
    button.focus();
    fireEvent.click(button);
    const dialog = await waitFor(() => {
      const found = openDialog();
      if (found === null) throw new Error("No dialog is open");
      return found;
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(await problems()).toEqual([]);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => {
      expect(document.activeElement).toBe(button);
    });
  });

  it.each(["/logs", "/logs/security"])("show the details of a log entry: %s", async (path) => {
    fullServer();
    renderAt(path);
    await settled();
    const [button] = await screen.findAllByRole("button", { name: /, details$/ });
    if (button === undefined) throw new Error("no row");
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(await problems()).toEqual([]);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => {
      expect(document.activeElement).toBe(button);
    });
  });
});
