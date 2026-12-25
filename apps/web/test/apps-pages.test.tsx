import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FULL, apiError, fakeApi, json, meAs } from "./fake-api";
import { FakeResizeObserver, renderAt } from "./render";

const APP_ID = "0198c0de-0000-7000-8000-000000000001";
const KEY_ID = "0198c0de-0000-7000-8000-000000000002";
// Not a real key: only its shape matters here.
const PLAINTEXT = "llmh_testkeyid_this-is-a-fake-secret-for-tests";

const app = (change: object = {}) => ({
  id: APP_ID,
  name: "Notes script",
  description: "Sums up my notes",
  createdAt: 1,
  updatedAt: 1,
  keyCount: 1,
  activeKeyCount: 1,
  lastUsedAt: null,
  ...change,
});

const key = (change: object = {}) => ({
  id: KEY_ID,
  appId: APP_ID,
  name: "laptop",
  keyId: "testkeyid",
  last4: "wxyz",
  allowedModels: null,
  rpmLimit: 20,
  monthlyTokenQuota: null,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: 1,
  monthRequests: 0,
  monthTokens: 0,
  status: "active",
  ...change,
});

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

type Handlers = Parameters<typeof fakeApi>[0];

const api = (handlers: Handlers = {}) =>
  fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/apps": () => json({ items: [app()], nextCursor: null }),
    [`GET /api/apps/${APP_ID}`]: () => json(app()),
    [`GET /api/apps/${APP_ID}/keys`]: () => json({ items: [key()], nextCursor: null }),
    "GET /api/models": () =>
      json({
        online: true,
        items: [model("qwen3:1.7b"), model("gemma3:1b", { exposed: false })],
        nextCursor: null,
      }),
    "GET /api/aliases": () =>
      json({ items: [{ alias: "chat-default", modelName: "qwen3:1.7b" }], nextCursor: null }),
    ...handlers,
  });

const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const click = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const dialogGone = () =>
  waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("monthly usage of a key", () => {
  it.each([
    ["without a limit", { monthTokens: 1234, monthRequests: 1 }, "1,234 tokens1 request"],
    [
      "below the limit",
      { monthTokens: 999, monthRequests: 12, monthlyTokenQuota: 1000 },
      "999 of 1,000 tokens12 requests",
    ],
    [
      "at the limit",
      { monthTokens: 1000, monthRequests: 12, monthlyTokenQuota: 1000 },
      "1,000 of 1,000 tokens12 requestsLimit reached",
    ],
  ])("shows it %s", async (_name, usage, expected) => {
    api({ [`GET /api/apps/${APP_ID}/keys`]: () => json({ items: [key(usage)] }) });
    renderAt(`/apps/${APP_ID}`);
    const row = (await screen.findByText("laptop")).closest("tr");
    if (row === null) throw new Error("no row");
    expect(within(row).getAllByRole("cell")[4]?.textContent).toBe(expected);
  });
});

describe("applications list", () => {
  it("lists applications, with and without keys", async () => {
    api({
      "GET /api/apps": () =>
        json({ items: [app(), app({ id: "old", name: "Old script", activeKeyCount: 0 })] }),
    });
    renderAt("/apps");
    const link = await screen.findByRole("link", { name: "Notes script" });
    expect(link.getAttribute("href")).toBe(`/apps/${APP_ID}`);
    expect(screen.getByRole("link", { name: "Old script" })).toBeDefined();
  });

  it("says what to do when there are none", async () => {
    api({ "GET /api/apps": () => json({ items: [] }) });
    renderAt("/apps");
    expect(await screen.findByText(/No applications yet/)).toBeDefined();
  });

  it("offers a retry when loading fails", async () => {
    let fail = true;
    api({
      "GET /api/apps": () => (fail ? apiError(503, "db_unavailable") : json({ items: [app()] })),
    });
    renderAt("/apps");
    await screen.findByText("db_unavailable message");
    fail = false;
    click("Try again");
    expect(await screen.findByText("Notes script")).toBeDefined();
  });

  it("creates one and opens it", async () => {
    const calls = api({ "POST /api/apps": () => json(app(), 201) });
    const view = renderAt("/apps");
    await screen.findByText("Notes script");
    click("New application");
    click("Create");
    expect(screen.getByText("Enter a name.")).toBeDefined();
    expect(calls.called("POST /api/apps")).toHaveLength(0);

    type("Name", "  Notes script ");
    click("Create");
    await waitFor(() => {
      expect(view.path()).toBe(`/apps/${APP_ID}`);
    });
    expect(calls.called("POST /api/apps")[0]?.body).toEqual({
      name: "Notes script",
      description: null,
    });
  });

  it("shows a name conflict in the dialog", async () => {
    api({ "POST /api/apps": () => apiError(409, "conflict") });
    renderAt("/apps");
    await screen.findByText("Notes script");
    click("New application");
    type("Name", "Notes script");
    click("Create");
    expect(await within(screen.getByRole("dialog")).findByText("conflict message")).toBeDefined();
  });
});

describe("one application", () => {
  it("sends only the changed field", async () => {
    const calls = api({ [`PATCH /api/apps/${APP_ID}`]: () => json(app({ description: null })) });
    renderAt(`/apps/${APP_ID}`);
    await screen.findByRole("heading", { name: "Notes script" });
    click("Edit");
    type("Description (optional)", "");
    click("Save");
    await dialogGone();
    expect(calls.called(`PATCH /api/apps/${APP_ID}`)[0]?.body).toEqual({ description: null });
  });

  it("offers deleting once no key is active, and deletes only after confirming", async () => {
    let revoked = false;
    let deleted = false;
    const calls = api({
      "GET /api/apps": () => json({ items: deleted ? [] : [app()] }),
      [`GET /api/apps/${APP_ID}`]: () =>
        deleted ? apiError(404, "not_found") : json(app({ activeKeyCount: revoked ? 0 : 1 })),
      [`GET /api/apps/${APP_ID}/keys`]: () =>
        json({ items: [key(revoked ? { status: "revoked", revokedAt: 5 } : {})] }),
      [`POST /api/keys/${KEY_ID}/revoke`]: () => {
        revoked = true;
        return json(key({ status: "revoked", revokedAt: 5 }));
      },
      [`DELETE /api/apps/${APP_ID}`]: () => {
        deleted = true;
        return new Response(null, { status: 204 });
      },
    });
    const view = renderAt(`/apps/${APP_ID}`);
    await screen.findByText("laptop");
    const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete" });
    const hint = "To delete it, revoke its active keys first.";
    expect(button().disabled).toBe(true);
    expect(screen.getByText(hint).id).toBe(button().getAttribute("aria-describedby"));

    click("Revoke laptop");
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Revoke" }),
    );
    await dialogGone();
    await waitFor(() => {
      expect(button().disabled).toBe(false);
    });
    expect(screen.queryByText(hint)).toBeNull();

    click("Delete");
    click("Cancel");
    await dialogGone();
    expect(calls.called(`DELETE /api/apps/${APP_ID}`)).toHaveLength(0);

    const reads = calls.called(`GET /api/apps/${APP_ID}`).length;
    click("Delete");
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }),
    );
    expect(await screen.findByText(/No applications yet/)).toBeDefined();
    expect(view.path()).toBe("/apps");
    expect(calls.called(`DELETE /api/apps/${APP_ID}`)).toHaveLength(1);
    expect(calls.called(`GET /api/apps/${APP_ID}`)).toHaveLength(reads); // no 404 on the way
  });

  it("shows why it was not deleted", async () => {
    api({
      [`GET /api/apps/${APP_ID}`]: () => json(app({ activeKeyCount: 0 })),
      [`DELETE /api/apps/${APP_ID}`]: () => apiError(409, "conflict"),
    });
    renderAt(`/apps/${APP_ID}`);
    await screen.findByText("laptop");
    click("Delete");
    const dialog = within(screen.getByRole("alertdialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
    expect(await dialog.findByText("conflict message")).toBeDefined();
  });

  it.each([404, 400])("shows a missing application (%i)", async (status) => {
    api({ [`GET /api/apps/${APP_ID}`]: () => apiError(status, "not_found") });
    renderAt(`/apps/${APP_ID}`);
    expect(await screen.findByRole("heading", { name: "Application not found" })).toBeDefined();
  });
});

describe("creating a key", () => {
  const CREATE = `POST /api/apps/${APP_ID}/keys`;

  async function open() {
    const view = renderAt(`/apps/${APP_ID}`);
    await screen.findByText("laptop");
    click("New API key");
    return view;
  }

  it("shows the key once, and forgets it when closed", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const calls = api({ [CREATE]: () => json({ ...key(), key: PLAINTEXT }, 201) });
    const { queryClient } = await open();
    type("Name", "laptop");
    click("Create key");
    const shown = await screen.findByLabelText<HTMLInputElement>("API key");
    expect(shown.value).toBe(PLAINTEXT);
    expect(screen.getByLabelText<HTMLInputElement>("Base URL").value).toBe(
      `${window.location.origin}/v1`,
    );
    expect(calls.called(CREATE)[0]?.body).toEqual({
      name: "laptop",
      allowedModels: null,
      rpmLimit: 20,
      monthlyTokenQuota: null,
      expiresAt: null,
    });

    click("Copy API key");
    await screen.findByRole("button", { name: "API key copied" });
    expect(writeText).toHaveBeenCalledWith(PLAINTEXT);

    const everywhere = () =>
      JSON.stringify([
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => [q.queryKey, q.state]),
        queryClient
          .getMutationCache()
          .getAll()
          .map((m) => m.state),
        Object.entries(localStorage),
        Object.entries(sessionStorage),
        window.location.href,
      ]);
    expect(everywhere()).not.toContain(PLAINTEXT); // also while it is shown

    click("I’ve saved this key");
    await dialogGone();
    expect(document.body.innerHTML).not.toContain(PLAINTEXT);
    expect(everywhere()).not.toContain(PLAINTEXT);

    click("New API key");
    expect(screen.queryByLabelText("API key")).toBeNull();
  });

  it("closes only with the button while the key is shown", async () => {
    api({ [CREATE]: () => json({ ...key(), key: PLAINTEXT }, 201) });
    await open();
    type("Name", "laptop");
    click("Create key");
    const shown = await screen.findByLabelText("API key");
    fireEvent.keyDown(shown, { key: "Escape" });
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay !== null) {
      fireEvent.pointerDown(overlay);
      fireEvent.click(overlay);
    }
    expect(screen.getByLabelText("API key")).toBe(shown);
  });

  it("closes the form with Escape before it is sent", async () => {
    api();
    await open();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    await dialogGone();
  });

  it("says when copying is not possible", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: () => Promise.reject(new Error("denied")) },
    });
    api({ [CREATE]: () => json({ ...key(), key: PLAINTEXT }, 201) });
    await open();
    type("Name", "laptop");
    click("Create key");
    await screen.findByLabelText("API key");
    click("Copy API key");
    expect(await screen.findByText(/Copying did not work/)).toBeDefined();
  });

  it("sends the chosen models, limits and expiry", async () => {
    const calls = api({ [CREATE]: () => json({ ...key(), key: PLAINTEXT }, 201) });
    await open();
    type("Name", "phone");
    fireEvent.click(screen.getByRole("checkbox", { name: /All exposed models/ }));
    click("Create key");
    expect(screen.getByText(/Choose at least one/)).toBeDefined();

    fireEvent.click(await screen.findByRole("checkbox", { name: /^chat-default/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "gemma3:1b not exposed" }));
    expect(screen.queryByText(/Choose at least one/)).toBeNull();
    type("Requests per minute", "5");
    type("Tokens per month", "1000");
    type("Expires", "30");
    const before = Date.now();
    click("Create key");
    await screen.findByLabelText("API key");
    const body = calls.called(CREATE)[0]?.body as { expiresAt: number };
    expect(body).toMatchObject({
      name: "phone",
      allowedModels: ["chat-default", "gemma3:1b"],
      rpmLimit: 5,
      monthlyTokenQuota: 1000,
    });
    const days30 = 30 * 24 * 60 * 60 * 1000;
    expect(body.expiresAt).toBeGreaterThanOrEqual(before + days30);
    expect(body.expiresAt).toBeLessThanOrEqual(Date.now() + days30);
  });

  it("shows a refusal and stays open", async () => {
    api({ [CREATE]: () => apiError(409, "conflict") });
    await open();
    type("Name", "laptop");
    click("Create key");
    expect(await within(screen.getByRole("dialog")).findByText("conflict message")).toBeDefined();
  });
});

describe("existing keys", () => {
  const KEYS = `GET /api/apps/${APP_ID}/keys`;

  it("edits only what changed, keeping a model that is gone", async () => {
    const calls = api({
      [KEYS]: () => json({ items: [key({ allowedModels: ["old:1b"] })] }),
      [`PATCH /api/keys/${KEY_ID}`]: () => json(key()),
    });
    renderAt(`/apps/${APP_ID}`);
    fireEvent.click(await screen.findByRole("button", { name: "Edit laptop" }));
    const gone = await screen.findByRole("checkbox", { name: "old:1b no longer exists" });
    expect(gone.getAttribute("aria-checked")).toBe("true");
    type("Requests per minute", "7");
    click("Save");
    await dialogGone();
    expect(calls.called(`PATCH /api/keys/${KEY_ID}`)[0]?.body).toEqual({ rpmLimit: 7 });
  });

  it("sends nothing when nothing changed", async () => {
    const calls = api();
    renderAt(`/apps/${APP_ID}`);
    fireEvent.click(await screen.findByRole("button", { name: "Edit laptop" }));
    click("Save");
    await dialogGone();
    expect(calls.calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
  });

  it("keeps the current expiry unless another is chosen", async () => {
    const expiresAt = Date.now() + 1_000_000_000;
    const calls = api({
      [KEYS]: () => json({ items: [key({ expiresAt })] }),
      [`PATCH /api/keys/${KEY_ID}`]: () => json(key()),
    });
    renderAt(`/apps/${APP_ID}`);
    fireEvent.click(await screen.findByRole("button", { name: "Edit laptop" }));
    expect(screen.getByLabelText<HTMLSelectElement>("Expires").value).toBe("keep");
    type("Expires", "never");
    click("Save");
    await dialogGone();
    expect(calls.called(`PATCH /api/keys/${KEY_ID}`)[0]?.body).toEqual({ expiresAt: null });
  });

  it("revokes only after confirming, and shows a failure", async () => {
    let answer = () => apiError(503, "db_unavailable");
    let revoked = false;
    const calls = api({
      [KEYS]: () => json({ items: [key(revoked ? { status: "revoked", revokedAt: 5 } : {})] }),
      [`POST /api/keys/${KEY_ID}/revoke`]: () => answer(),
    });
    renderAt(`/apps/${APP_ID}`);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke laptop" }));
    expect(calls.called(`POST /api/keys/${KEY_ID}/revoke`)).toHaveLength(0);
    const dialog = within(screen.getByRole("alertdialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Revoke" }));
    await dialog.findByText("db_unavailable message");

    answer = () => {
      revoked = true;
      return json(key({ status: "revoked", revokedAt: 5 }));
    };
    fireEvent.click(dialog.getByRole("button", { name: "Revoke" }));
    await dialogGone();
    expect(await screen.findByText("Revoked")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Edit laptop" })).toBeNull();
  });
});
