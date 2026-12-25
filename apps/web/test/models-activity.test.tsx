import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OPS_POLL_MS } from "@/hooks/use-model-ops";
import { FULL, apiError, fakeApi, json, meAs } from "./fake-api";
import { renderAt } from "./render";

// The operations of the Models page against a fake Worker that remembers them.

const model = (name: string, change: object = {}) => ({
  name,
  installed: true,
  exposed: false,
  loaded: false,
  vramMb: null,
  displayName: null,
  contextLength: 4096,
  maxContextLength: 40_960,
  maxOutputTokens: 1024,
  defaultParams: {},
  systemPrompt: null,
  family: "qwen3",
  parameterSize: "1.7B",
  quantization: "Q4_K_M",
  sizeBytes: 1_400_000_000,
  capabilities: ["completion"],
  ...change,
});

interface Op {
  opId: string;
  kind: string;
  target: string;
  status: string;
  startedAt: number;
  [field: string]: unknown;
}

/** Newest first, like the server's list. */
let ops: Op[];
let models: ReturnType<typeof model>[];
let online: boolean;

const start = (kind: string, target: string, change: object = {}) => {
  const opId = `op-${String(ops.length + 1)}`;
  ops.unshift({ opId, kind, target, status: "running", startedAt: ops.length, ...change });
  return json({ opId }, 202);
};
const end = (opId: string, change: object = { status: "succeeded" }) => {
  ops = ops.map((op) =>
    op.opId === opId ? { ...op, finishedAt: 1_765_584_000_000, ...change } : op,
  );
};

type Handlers = Parameters<typeof fakeApi>[0];
const api = (handlers: Handlers = {}) =>
  fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/models": () => json({ online, items: models }),
    "GET /api/aliases": () => json({ items: [{ alias: "chat-default", modelName: "qwen3:1.7b" }] }),
    "GET /api/ops": () => json({ items: ops }),
    "POST /api/models/pull": ({ body }) => start("pull", (body as { name: string }).name),
    "DELETE /api/models/gemma3%3A1b": () => start("delete", "gemma3:1b"),
    "POST /api/models/gemma3%3A1b/load": () => start("load", "gemma3:1b"),
    "POST /api/models/qwen3%3A1.7b/unload": () => start("unload", "qwen3:1.7b"),
    ...handlers,
  });

const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>("button", { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(await button(name));
};
const activity = () => screen.findByRole("region", { name: "Activity" });
/** Longer than one poll. */
const POLLED = { timeout: OPS_POLL_MS + 2_000 };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reset() {
  ops = [];
  online = true;
  models = [model("gemma3:1b"), model("qwen3:1.7b", { loaded: true, vramMb: 1503 })];
}

describe("model operations", () => {
  // Waits for three real polls.
  it(
    "download a model and show how far it is, until it is in the list",
    { timeout: 20_000 },
    async () => {
      reset();
      const calls = api();
      renderAt("/models");
      await screen.findByRole("region", { name: "On your PC" });
      await press("Download model");
      expect(screen.queryByRole("region", { name: "Activity" })).toBeNull();
      const dialog = within(screen.getByRole("dialog"));
      const link = dialog.getByRole("link", { name: "Ollama library" });
      expect(link.getAttribute("href")).toBe("https://ollama.com/library");
      expect(link.getAttribute("rel")).toContain("noopener");
      fireEvent.click(dialog.getByRole("button", { name: "Download" }));
      expect(dialog.getByText(/Enter a name/)).toBeDefined();
      const name = dialog.getByLabelText("Model name");
      fireEvent.change(name, { target: { value: "ollama run new:1b" } });
      fireEvent.click(dialog.getByRole("button", { name: "Download" }));

      const bar = await screen.findByRole("progressbar", { name: "Downloading new:1b" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(calls.called("POST /api/models/pull")[0]?.body).toEqual({ name: "new:1b" });
      expect(bar.getAttribute("aria-valuenow")).toBeNull();

      ops = ops.map((op) => ({
        ...op,
        progress: { completed: 700_000_000, total: 1_400_000_000 },
      }));
      await screen.findByText("0.7 GB of 1.4 GB (50%)", {}, POLLED);
      expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");

      models = [...models, model("new:1b")];
      end("op-1");
      await screen.findByText("Downloaded new:1b", {}, POLLED);
      expect(await screen.findByRole("switch", { name: "Expose new:1b" })).toBeDefined();
      expect(calls.called("GET /api/models")).toHaveLength(2);

      // Nothing is open any more: the page stops asking.
      const asked = calls.called("GET /api/ops").length;
      await new Promise((resolve) => setTimeout(resolve, OPS_POLL_MS * 1.5));
      expect(calls.called("GET /api/ops")).toHaveLength(asked);
    },
  );

  it("are there again after a reload, and can be cancelled", async () => {
    reset();
    start("pull", "new:1b");
    start("load", "gemma3:1b");
    const calls = api({ "POST /api/ops/op-1/cancel": () => json({ opId: "op-1" }, 202) });
    renderAt("/models");
    const list = within(await activity());
    expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Downloading new:1b"),
      expect.stringContaining("Waiting"),
    ]);
    // Its row says so too, and offers nothing else meanwhile.
    expect(screen.getByText("Loading…")).toBeDefined();
    expect((await button("Load gemma3:1b")).disabled).toBe(true);
    expect((await button("Delete gemma3:1b")).disabled).toBe(true);
    expect((await button("Unload qwen3:1.7b")).disabled).toBe(false);

    const cancel = await button("Cancel: Downloading new:1b");
    fireEvent.click(cancel);
    await waitFor(() => {
      expect(cancel.textContent).toBe("Cancelling…");
    });
    expect(cancel.disabled).toBe(true);
    expect(calls.called("POST /api/ops/op-1/cancel")).toHaveLength(1);
    end("op-1", { status: "failed", error: { code: "cancelled", message: "cancelled" } });
    await screen.findByText("Cancelled: download new:1b", {}, POLLED);
    expect(screen.getByText(/continue where it stopped/)).toBeDefined();
  });

  it("load and unload", async () => {
    reset();
    const calls = api();
    renderAt("/models");
    expect(await screen.findByText("Loaded · 1.5 GB GPU memory")).toBeDefined();
    await press("Load gemma3:1b");
    expect(await screen.findByText("This can take a minute.")).toBeDefined();
    await press("Unload qwen3:1.7b");
    expect(await screen.findByText("Unloading…")).toBeDefined();
    expect(calls.called("POST /api/models/gemma3%3A1b/load")).toHaveLength(1);
    expect(calls.called("POST /api/models/qwen3%3A1.7b/unload")).toHaveLength(1);
  });

  it.each([
    ["node_offline", 503],
    ["node_paused", 503],
    ["queue_full", 503],
  ])("show a refusal with %s", async (code, status) => {
    reset();
    api({
      "POST /api/models/gemma3%3A1b/load": () => apiError(status, code),
      "POST /api/models/pull": () => apiError(status, code),
    });
    renderAt("/models");
    await press("Load gemma3:1b");
    expect((await screen.findByRole("alert")).textContent).toBe(`${code} message`);
    await press("Download model");
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Model name"), { target: { value: "new:1b" } });
    fireEvent.click(dialog.getByRole("button", { name: "Download" }));
    expect(await dialog.findByText(`${code} message`)).toBeDefined(); // it stays open
  });

  it("delete only after confirming", async () => {
    reset();
    const calls = api();
    renderAt("/models");
    await press("Delete gemma3:1b");
    const dialog = within(screen.getByRole("alertdialog"));
    expect(dialog.getByText(/settings are kept/).textContent).not.toContain("errors");
    expect(calls.called("DELETE /api/models/gemma3%3A1b")).toHaveLength(0);
    fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Deleting…")).toBeDefined();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls.called("DELETE /api/models/gemma3%3A1b")).toHaveLength(1);
  });

  it("warn about clients before deleting an exposed model", async () => {
    reset();
    models = [model("gemma3:1b", { exposed: true })];
    api();
    renderAt("/models");
    await press("Delete gemma3:1b");
    expect(screen.getByRole("alertdialog").textContent).toContain("will get errors");
  });

  it("do not delete a model that an alias points to", async () => {
    reset();
    const calls = api();
    renderAt("/models");
    await press("Delete qwen3:1.7b");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("while chat-default points to it");
    expect(within(dialog).queryByRole("button", { name: "Delete" })).toBeNull();
    await press("OK");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("are off while the PC is offline", async () => {
    reset();
    online = false;
    api();
    renderAt("/models");
    for (const name of ["Download model", "Load gemma3:1b", "Delete gemma3:1b"]) {
      expect((await button(name)).disabled).toBe(true);
    }
  });

  it("show the last three that ended, and the others on request", async () => {
    reset();
    for (let i = 1; i <= 5; i++) {
      start("load", `m${String(i)}:1b`);
      end(`op-${String(i)}`);
    }
    api();
    renderAt("/models");
    const list = within(await activity());
    expect(list.getAllByRole("listitem").map((li) => li.textContent.slice(0, 12))).toEqual([
      "Loaded m5:1b",
      "Loaded m4:1b",
      "Loaded m3:1b",
    ]);
    await press("Show all 5");
    expect(list.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("leave the rest of the page working when they cannot be read", async () => {
    reset();
    api({ "GET /api/ops": () => apiError(500, "internal") });
    renderAt("/models");
    expect(await screen.findByText(/The activity could not be loaded/)).toBeDefined();
    expect(screen.getByRole("switch", { name: "Expose gemma3:1b" })).toBeDefined();
  });
});
