import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FULL, apiError, fakeApi, json, meAs, type Call } from "./fake-api";
import { FakeResizeObserver, renderAt } from "./render";

const model = (name: string, change: object = {}) => ({
  name,
  installed: true,
  exposed: true,
  loaded: false,
  parameterSize: "1.7B",
  quantization: "Q4_K_M",
  sizeBytes: 1_400_000_000,
  family: "qwen3",
  capabilities: ["completion", "thinking"],
  vramMb: null,
  displayName: null,
  contextLength: 4096,
  maxContextLength: 40_960,
  maxOutputTokens: 1024,
  defaultParams: {},
  systemPrompt: null,
  ...change,
});

const QWEN = "PATCH /api/models/qwen3%3A1.7b";
const GEMMA = "PATCH /api/models/gemma3%3A1b";
const PUT_ALIAS = "PUT /api/aliases/chat-default";

type Handlers = Parameters<typeof fakeApi>[0];

const api = (handlers: Handlers = {}) =>
  fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/models": () =>
      json({
        online: true,
        items: [model("gemma3:1b", { exposed: false }), model("qwen3:1.7b", { loaded: true })],
        nextCursor: null,
      }),
    "GET /api/aliases": () =>
      json({ items: [{ alias: "chat-default", modelName: "qwen3:1.7b" }], nextCursor: null }),
    "GET /api/ops": () => json({ items: [], nextCursor: null }),
    ...handlers,
  });

const toggle = (name: string) => screen.findByRole("switch", { name: `Expose ${name}` });
const isOn = (el: HTMLElement) => el.getAttribute("aria-checked") === "true";
const click = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const dialogGone = () =>
  waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
const aliasesOpen = () => screen.getByText("Aliases").closest("details")?.open;
const exposedOf = (call: Call) => (call.body as { exposed: boolean }).exposed;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("models", () => {
  it("lists models with their state", async () => {
    api();
    renderAt("/models");
    expect(isOn(await toggle("qwen3:1.7b"))).toBe(true);
    expect(isOn(await toggle("gemma3:1b"))).toBe(false);
    expect(screen.getAllByText("qwen3 · 1.7B · Q4_K_M · 1.4 GB · thinking")).toHaveLength(2);
    expect(screen.getAllByText("Loaded")).toHaveLength(1);
    expect(screen.queryByText(/Your PC is offline/)).toBeNull();
  });

  it("says when the PC is offline and a model is gone", async () => {
    api({
      "GET /api/models": () =>
        json({ online: false, items: [model("qwen3:1.7b", { installed: false })] }),
    });
    renderAt("/models");
    expect(await screen.findByText(/Your PC is offline/)).toBeDefined();
    expect(screen.getByRole("heading", { name: "No longer on your PC" })).toBeDefined();
    expect(screen.getByText(/No models yet/)).toBeDefined();
    expect(screen.getByText("Not available")).toBeDefined(); // the alias pointing to it
  });

  it("explains an empty list", async () => {
    api({
      "GET /api/models": () => json({ online: false, items: [] }),
      "GET /api/aliases": () => json({ items: [] }),
    });
    renderAt("/models");
    expect(await screen.findByText(/No models yet/)).toBeDefined();
    fireEvent.click(screen.getByText("Aliases"));
    expect(aliasesOpen()).toBe(true);
    expect(screen.getByText("No aliases yet.")).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "New alias" }).disabled).toBe(
      true,
    );
  });

  it("saves a switch at once, without reading the list again", async () => {
    const calls = api({
      [GEMMA]: (call) => json(model("gemma3:1b", { exposed: exposedOf(call) })),
    });
    renderAt("/models");
    fireEvent.click(await toggle("gemma3:1b"));
    await waitFor(async () => {
      expect(isOn(await toggle("gemma3:1b"))).toBe(true);
    });
    fireEvent.click(await toggle("gemma3:1b")); // no alias points to it: no question
    await waitFor(async () => {
      expect(isOn(await toggle("gemma3:1b"))).toBe(false);
    });
    expect(calls.called(GEMMA).map((c) => c.body)).toEqual([{ exposed: true }, { exposed: false }]);
    expect(calls.called("GET /api/models")).toHaveLength(1);
  });

  it("keeps the old state and says so when saving fails", async () => {
    api({ [GEMMA]: () => apiError(503, "db_unavailable") });
    renderAt("/models");
    fireEvent.click(await toggle("gemma3:1b"));
    expect(await screen.findByText("db_unavailable message")).toBeDefined();
    expect(isOn(await toggle("gemma3:1b"))).toBe(false);
  });

  it("asks before hiding a model that an alias points to", async () => {
    const calls = api({ [QWEN]: () => json(model("qwen3:1.7b", { exposed: false })) });
    renderAt("/models");
    fireEvent.click(await toggle("qwen3:1.7b"));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("chat-default");
    click("Cancel");
    await dialogGone();
    expect(calls.called(QWEN)).toHaveLength(0);
    expect(isOn(await toggle("qwen3:1.7b"))).toBe(true);

    fireEvent.click(await toggle("qwen3:1.7b"));
    click("Stop serving");
    await dialogGone();
    expect(isOn(await toggle("qwen3:1.7b"))).toBe(false);
    expect(screen.getByText("Not available")).toBeDefined();
  });
});

describe("model settings", () => {
  const dialog = () => within(screen.getByRole("dialog"));
  const type = (label: string | RegExp, value: string) => {
    fireEvent.change(dialog().getByLabelText(label), { target: { value } });
  };
  const open = async (name = "qwen3:1.7b") => {
    fireEvent.click(await screen.findByRole("button", { name: `Settings for ${name}` }));
  };

  it("are changed in a dialog, which sends only the changes", async () => {
    const calls = api({
      [QWEN]: ({ body }) => json({ ...model("qwen3:1.7b"), ...(body as object) }),
    });
    renderAt("/models");
    await open();
    expect(dialog().getByText(/This model can handle 40,960/)).toBeDefined();
    type("Context length (tokens)", "50000");
    expect(dialog().getByText(/slower/i, { selector: "#model-contextLength-hint" })).toBeDefined();
    expect(dialog().queryByText(/Enter a whole number/)).toBeNull(); // not before saving
    click("Save");
    expect(dialog().getByText("Enter a whole number from 512 to 40,960.")).toBeDefined();
    expect(calls.called(QWEN)).toHaveLength(0);

    type("Context length (tokens)", "8192");
    type("Display name (optional)", "Small one");
    type("System prompt (optional)", "Be brief.");
    fireEvent.click(dialog().getByRole("checkbox", { name: "Think before answering" }));
    click("Save");
    await dialogGone();
    const sent = {
      displayName: "Small one",
      contextLength: 8192,
      defaultParams: { think: true },
      systemPrompt: "Be brief.",
    };
    expect(calls.called(QWEN).map((c) => c.body)).toEqual([sent]);
    expect(screen.getByText("Small one")).toBeDefined();
    expect(screen.getByText("Loaded")).toBeDefined(); // what the answer does not have stays

    // The list was not read again, and the form starts with what is stored now.
    expect(calls.called("GET /api/models")).toHaveLength(1);
    await open();
    expect(dialog().getByLabelText<HTMLInputElement>(/Context length/).value).toBe("8192");
    click("Save"); // nothing changed
    await dialogGone();
    expect(calls.called(QWEN)).toHaveLength(1);
  });

  it("show a refusal and stay open", async () => {
    api({ [QWEN]: () => apiError(400, "validation_failed") });
    renderAt("/models");
    await open();
    type("Seed", "5");
    click("Save");
    expect(await dialog().findByText("validation_failed message")).toBeDefined();
    expect(dialog().getByLabelText<HTMLInputElement>("Seed").value).toBe("5");
  });

  it("can be changed offline, and offer thinking only to a model that can", async () => {
    const plain = model("plain:1b", { capabilities: ["completion"], maxContextLength: null });
    api({ "GET /api/models": () => json({ online: false, items: [plain] }) });
    renderAt("/models");
    await open("plain:1b");
    expect(dialog().queryByRole("checkbox")).toBeNull();
    expect(dialog().queryByText(/This model can handle/)).toBeNull();
  });
});

describe("models no longer on the PC", () => {
  const gone = [
    model("gemma3:1b", { exposed: false }),
    model("old:1b", { installed: false }),
    model("older:1b", { installed: false, exposed: false }),
  ];

  it("are listed apart and can be downloaded again", async () => {
    let ops: object[] = [];
    const calls = api({
      "GET /api/models": () => json({ online: true, items: gone }),
      "GET /api/ops": () => json({ items: ops }),
      "POST /api/models/pull": () => {
        ops = [{ opId: "1", kind: "pull", target: "old:1b", status: "running", startedAt: 1 }];
        return json({ opId: "1" }, 202);
      },
    });
    renderAt("/models");
    const region = within(await screen.findByRole("region", { name: "No longer on your PC" }));
    expect(region.getAllByRole("listitem")).toHaveLength(2);
    expect(region.getAllByText("Exposed")).toHaveLength(1);
    expect(screen.queryByRole("switch", { name: "Expose old:1b" })).toBeNull();
    click("Download again: old:1b");
    expect(await region.findByText("Downloading…")).toBeDefined();
    expect(calls.called("POST /api/models/pull")[0]?.body).toEqual({ name: "old:1b" });
    const again = (name: string) =>
      screen.getByRole<HTMLButtonElement>("button", { name: `Download again: ${name}` }).disabled;
    expect([again("old:1b"), again("older:1b")]).toEqual([true, false]);
  });

  it("show no list when there are none", async () => {
    api();
    renderAt("/models");
    await toggle("qwen3:1.7b");
    expect(screen.queryByText("No longer on your PC")).toBeNull();
  });
});

describe("aliases", () => {
  it("are folded away until there is one, and explained", async () => {
    api({ "GET /api/aliases": () => json({ items: [] }) });
    renderAt("/models");
    await toggle("qwen3:1.7b");
    expect(aliasesOpen()).toBe(false);
    expect(screen.getByText("(optional)")).toBeDefined();
    const text = screen.getByText(/second name for a model/).textContent;
    expect(text).toContain("for example qwen3:1.7b."); // one that can be used, not gemma3:1b
    expect(screen.getByText(/names of OpenAI models/)).toBeDefined();
  });

  it("creates one, checking the name first", async () => {
    const calls = api({
      "PUT /api/aliases/fast": () => json({ alias: "fast", modelName: "gemma3:1b" }),
    });
    renderAt("/models");
    await screen.findByRole("button", { name: "Edit chat-default" });
    expect(aliasesOpen()).toBe(true);
    expect(screen.queryByText("(optional)")).toBeNull();
    click("New alias");
    const name = screen.getByLabelText("Alias");
    // The first model that can be used is chosen already.
    expect(screen.getByLabelText<HTMLSelectElement>("Model").value).toBe("qwen3:1.7b");
    for (const bad of ["", "a", "Fast", "-fast", ".fast", "a b", "x".repeat(49)]) {
      fireEvent.change(name, { target: { value: bad } });
      click("Create");
      expect(screen.getByText(/Use 2 to 48/)).toBeDefined();
    }
    fireEvent.change(name, { target: { value: "gpt-4.1-mini" } });
    expect(screen.queryByText(/Use 2 to 48/)).toBeNull();
    fireEvent.change(name, { target: { value: "chat-default" } });
    expect(screen.getByText(/already exists/)).toBeDefined();
    expect(calls.calls.filter((c) => c.method === "PUT")).toHaveLength(0);

    fireEvent.change(name, { target: { value: "fast" } });
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gemma3:1b" } });
    click("Create");
    await dialogGone();
    expect(calls.called("PUT /api/aliases/fast")[0]?.body).toEqual({ modelName: "gemma3:1b" });
    await waitFor(() => {
      expect(calls.called("GET /api/aliases")).toHaveLength(2);
    });
  });

  it("points one to another model, and shows a refusal", async () => {
    let answer = () => apiError(400, "invalid_request");
    const calls = api({ [PUT_ALIAS]: () => answer() });
    renderAt("/models");
    fireEvent.click(await screen.findByRole("button", { name: "Edit chat-default" }));
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gemma3:1b" } });
    click("Save");
    await within(screen.getByRole("dialog")).findByText("invalid_request message");
    answer = () => json({ alias: "chat-default", modelName: "gemma3:1b" });
    click("Save");
    await dialogGone();
    expect(calls.called(PUT_ALIAS)[1]?.body).toEqual({ modelName: "gemma3:1b" });
  });

  it("deletes one only after confirming", async () => {
    let deleted = false;
    const calls = api({
      "GET /api/aliases": () =>
        json({ items: deleted ? [] : [{ alias: "chat-default", modelName: "qwen3:1.7b" }] }),
      "DELETE /api/aliases/chat-default": () => {
        deleted = true;
        return new Response(null, { status: 204 });
      },
    });
    renderAt("/models");
    fireEvent.click(await screen.findByRole("button", { name: "Delete chat-default" }));
    expect(calls.called("DELETE /api/aliases/chat-default")).toHaveLength(0);
    click("Delete");
    expect(await screen.findByText("No aliases yet.")).toBeDefined();
    expect(aliasesOpen()).toBe(true); // it does not fold under the owner's hands
    await dialogGone();
  });
});
