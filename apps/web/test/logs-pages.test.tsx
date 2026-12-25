import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDate } from "@/lib/format";
import { BUCKET } from "./dashboard-data";
import { apiError, fakeApi, FULL, json, meAs, type Call } from "./fake-api";
import { renderAt } from "./render";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const APP_ID = "0198c0de-0000-7000-8000-000000000001";
const DAY = 86_400_000;

const request = (id: string, change: object = {}) => ({
  id,
  at: 1_797_000_000_000,
  source: "api",
  appId: APP_ID,
  apiKeyId: null,
  requestedModel: "qwen3:1.7b",
  model: "qwen3:1.7b",
  stream: true,
  status: "ok",
  errorCode: null,
  httpStatus: 200,
  promptTokens: 1200,
  completionTokens: 34,
  queueMs: 0,
  ttftMs: 210,
  totalMs: 12_345,
  loadMs: 5,
  evalMs: 900,
  tokensPerSec: 40,
  ...change,
});

type Handlers = Parameters<typeof fakeApi>[0];

const api = (handlers: Handlers = {}) =>
  fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/apps": () =>
      json({
        items: [
          {
            id: APP_ID,
            name: "Notes script",
            description: null,
            keyCount: 1,
            activeKeyCount: 1,
            lastUsedAt: null,
          },
        ],
        nextCursor: null,
      }),
    "GET /api/usage/summary": () =>
      json({
        buckets: [
          { ...BUCKET, key: "qwen3:1.7b" },
          { ...BUCKET, key: null },
        ],
        totals: BUCKET,
      }),
    "GET /api/usage/requests": () => json({ items: [request("r1")], nextCursor: null }),
    ...handlers,
  });

const rows = async (name: string) =>
  within(await screen.findByRole("table", { name }))
    .getAllByRole("row")
    .map((row) => within(row).queryAllByRole("cell"))
    .filter((cells) => cells.length > 0) // not the headings of the columns and days
    .map((cells) => cells.map((cell) => cell.textContent));

const choose = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

describe("request log", () => {
  it("shows who asked, the model, the result and the numbers", async () => {
    api({
      "GET /api/usage/requests": () =>
        json({
          items: [
            request("r1", { requestedModel: "chat-default" }),
            request("r2", {
              appId: null,
              source: "chat",
              model: null,
              requestedModel: "nope",
              status: "error",
              errorCode: "model_not_found",
              promptTokens: null,
              completionTokens: null,
              ttftMs: null,
              totalMs: null,
            }),
            request("r3", { status: "cancelled" }),
            request("r4", { appId: null, source: "playground" }), // from before version 2
          ],
          nextCursor: null,
        }),
    });
    renderAt("/logs");
    await screen.findByText("Notes script", { selector: "option" });
    const [first, second, third, fourth] = await rows("Requests");
    expect(first?.slice(1)).toEqual([
      "Notes script",
      "qwen3:1.7basked for chat-default",
      "Answered",
      "1,234",
      "12.3 s",
    ]);
    expect(second?.slice(1)).toEqual([
      "Chat",
      "nopenot found",
      "FailedNo model or alias with this name could be used. model_not_found",
      "–",
      "–",
    ]);
    expect(third?.[3]).toBe("Cancelled");
    expect(fourth?.[1]).toBe("Playground");
    const sources = within(screen.getByLabelText("Source")).getAllByRole("option");
    expect(sources.map((o) => o.textContent)).toEqual(["All", "API", "Chat", "System"]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("names a deleted application only when it is sure that it is gone", async () => {
    let fail = true;
    api({
      "GET /api/apps": () => (fail ? apiError(503, "db_unavailable") : json({ items: [] })),
    });
    const view = renderAt(`/logs?app=${APP_ID}`);
    expect((await rows("Requests"))[0]?.[1]).toBe("Unknown application");
    view.unmount();

    fail = false;
    renderAt(`/logs?app=${APP_ID}`);
    const option = await screen.findByText("Deleted application", { selector: "option" });
    expect((option as HTMLOptionElement).selected).toBe(true);
    expect((await rows("Requests"))[0]?.[1]).toBe("Deleted application");
  });

  it("sends the filters, keeps them in the address, and can clear them", async () => {
    const fake = api();
    const view = renderAt("/logs");
    await rows("Requests");
    const last = () => fake.called("GET /api/usage/requests").at(-1)?.query ?? {};
    expect(Object.keys(last()).sort()).toEqual(["from", "to"]);
    expect(Number(last().to) - Number(last().from)).toBe(7 * DAY);

    await screen.findByText("Notes script", { selector: "option" });
    await screen.findByText("qwen3:1.7b", { selector: "option" });
    choose("Application", APP_ID);
    choose("Model", "qwen3:1.7b");
    choose("Status", "error");
    choose("Source", "api");
    choose("Period", "30");
    await waitFor(() => {
      expect(last()).toMatchObject({
        appId: APP_ID,
        model: "qwen3:1.7b",
        status: "error",
        source: "api",
      });
      expect(Number(last().to) - Number(last().from)).toBe(30 * DAY);
    });
    expect(Object.fromEntries(new URLSearchParams(view.router.state.location.search))).toEqual({
      days: "30",
      app: APP_ID,
      model: "qwen3:1.7b",
      status: "error",
      source: "api",
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => {
      expect(view.router.state.location.search).toBe("");
    });
    expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe("");
  });

  it("starts with the filters of the address, also for a model without requests", async () => {
    const fake = api({ "GET /api/usage/requests": () => json({ items: [], nextCursor: null }) });
    renderAt("/logs?model=gone%3A1b&status=cancelled");
    expect(await screen.findByText("No requests match these filters.")).toBeDefined();
    expect(fake.called("GET /api/usage/requests")[0]?.query).toMatchObject({
      model: "gone:1b",
      status: "cancelled",
    });
    expect(screen.getByLabelText<HTMLSelectElement>("Model").value).toBe("gone:1b");
  });

  it("shows everything about a request when its row is opened", async () => {
    api({
      "GET /api/usage/requests": () =>
        json({
          items: [
            request("r1", {
              requestedModel: "chat-default",
              status: "error",
              errorCode: "node_disconnected",
              httpStatus: 502,
            }),
          ],
          nextCursor: null,
        }),
    });
    renderAt("/logs");
    await screen.findByText("Notes script", { selector: "option" });
    const time = await screen.findByRole("button", { name: /, details$/ });
    fireEvent.click(await screen.findByText("Failed", { selector: "span" })); // anywhere in the row
    const dialog = screen.getByRole("dialog", { name: "Request" });
    const labels = within(dialog).getAllByRole("term");
    const values = within(dialog).getAllByRole("definition");
    expect(labels.map((label, i) => [label.textContent, values[i]?.textContent])).toEqual([
      ["From", "Notes script"],
      ["Model asked for", "chat-default"],
      ["Model used", "qwen3:1.7b"],
      [
        "Result",
        "Failed (HTTP 502)Your PC lost its connection during the answer. node_disconnected",
      ],
      ["Tokens in", "1,200"],
      ["Tokens out", "34"],
      ["Speed", "40 tokens/s"],
      ["Waited", "0.00 s"],
      ["Model loading", "0.01 s"],
      ["First token after", "0.21 s"],
      ["Total time", "12.3 s"],
      ["Streamed", "Yes"],
      ["Request ID", "r1Copy"],
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(time); // also when the mouse opened it elsewhere
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open a row while its text is being marked", async () => {
    api();
    renderAt("/logs");
    const model = await screen.findByText("qwen3:1.7b", { selector: "td" });
    vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false } as Selection);
    fireEvent.click(model);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /, details$/ }));
    expect(screen.getByRole("dialog")).toBeDefined();
  });

  it("shows only failed requests with one button, and all again", async () => {
    const fake = api();
    const view = renderAt("/logs?days=30");
    const button = await screen.findByRole("button", { name: "Failed only" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    await waitFor(() => {
      expect(fake.called("GET /api/usage/requests").at(-1)?.query.status).toBe("error");
    });
    expect(view.router.state.location.search).toBe("?days=30&status=error");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe("error");
    fireEvent.click(button);
    await waitFor(() => {
      expect(view.router.state.location.search).toBe("?days=30");
    });
  });

  it("has one heading for a day that goes on in the next page", async () => {
    const at = (day: number, hour: number) => new Date(2026, 5, day, hour).getTime();
    api({
      "GET /api/usage/requests": ({ query }: Call) =>
        query.cursor === undefined
          ? json({
              items: [request("r1", { at: at(9, 8) }), request("r2", { at: at(8, 20) })],
              nextCursor: "c1",
            })
          : json({
              items: [request("r3", { at: at(8, 10) }), request("r4", { at: at(7, 10) })],
              nextCursor: null,
            }),
    });
    renderAt("/logs");
    const days = () => screen.getAllByRole("rowheader").map((heading) => heading.textContent);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(async () => {
      expect(await rows("Requests")).toHaveLength(4);
    });
    expect(days()).toEqual([9, 8, 7].map((day) => formatDate(at(day, 12))));
  });

  it("adds the next page, starts again with another filter, and on refresh", async () => {
    const pages = ({ query }: Call) =>
      query.cursor === "c1"
        ? json({ items: [request("r2", { promptTokens: 2 })], nextCursor: null })
        : json({ items: [request("r1", { promptTokens: 1 })], nextCursor: "c1" });
    const fake = api({ "GET /api/usage/requests": pages });
    renderAt("/logs");
    const tokens = async () => (await rows("Requests")).map((row) => row[4]);
    expect(await tokens()).toEqual(["35"]);
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(async () => {
      expect(await tokens()).toEqual(["35", "36"]);
    });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    choose("Status", "ok");
    await waitFor(async () => {
      expect(await tokens()).toEqual(["35"]);
    });
    expect(fake.called("GET /api/usage/requests").at(-1)?.query).not.toHaveProperty("cursor");

    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(async () => {
      expect(await tokens()).toEqual(["35", "36"]);
    });
    const before = fake.called("GET /api/usage/requests").length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(async () => {
      expect(await tokens()).toEqual(["35"]);
    });
    expect(fake.called("GET /api/usage/requests")).toHaveLength(before + 1);
  });

  it("keeps the loaded requests when the next page fails", async () => {
    let broken = true;
    api({
      "GET /api/usage/requests": ({ query }: Call) =>
        query.cursor === undefined
          ? json({ items: [request("r1")], nextCursor: "c1" })
          : broken
            ? apiError(500, "internal")
            : json({ items: [request("r2")], nextCursor: null }),
    });
    renderAt("/logs");
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText(/went wrong on the server/)).toBeDefined();
    expect(await rows("Requests")).toHaveLength(1);
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(async () => {
      expect(await rows("Requests")).toHaveLength(2);
    });
  });

  it("offers a retry when it cannot be loaded", async () => {
    let answer = () => apiError(500, "internal");
    api({ "GET /api/usage/requests": () => answer() });
    renderAt("/logs");
    const retry = await screen.findByRole("button", { name: "Try again" });
    answer = () => json({ items: [], nextCursor: null });
    fireEvent.click(retry);
    expect(await screen.findByText("No requests in this period.")).toBeDefined();
  });
});

describe("security, changes and PC", () => {
  const event = (id: string, change: object) => ({
    id,
    at: 1_797_000_000_000,
    targetType: null,
    targetId: null,
    details: null,
    ip: null,
    ...change,
  });
  const EVENTS: Record<string, object[]> = {
    security: [
      event("1", {
        action: "auth.login_failed",
        details: { userKnown: false, stage: "password" },
        ip: "203.0.113.7",
      }),
    ],
    changes: [event("2", { action: "app.archive", targetType: "app", targetId: APP_ID })],
    pc: [
      event("3", {
        action: "node.disconnected",
        details: { connectionId: "conn-1", code: 1006, wasClean: false, hadHello: true },
      }),
    ],
  };
  const withEvents = () =>
    api({
      "GET /api/audit": ({ query }: Call) =>
        json({ items: EVENTS[query.category ?? ""] ?? [], nextCursor: null }),
    });

  it("have tabs of their own, each with its own events", async () => {
    const fake = withEvents();
    const view = renderAt("/logs");
    const tabs = within(await screen.findByRole("navigation", { name: "Logs" }));
    expect(tabs.getAllByRole("link").map((tab) => tab.textContent)).toEqual([
      "Requests",
      "Security",
      "Changes",
      "PC",
    ]);
    fireEvent.click(tabs.getByRole("link", { name: "Security" }));
    expect((await rows("Security")).map((row) => row.slice(1))).toEqual([
      ["Login failed", "203.0.113.7"],
    ]);
    expect(view.path()).toBe("/logs/security");

    fireEvent.click(tabs.getByRole("link", { name: "Changes" }));
    await screen.findByText("Notes script");
    expect((await rows("Changes")).map((row) => row.slice(1))).toEqual([
      ["Application archived", "Notes script", "–"],
    ]);
    expect(view.path()).toBe("/logs/changes");

    fireEvent.click(tabs.getByRole("link", { name: "PC" }));
    expect((await rows("PC")).map((row) => row.slice(1))).toEqual([["PC disconnected", "–"]]);
    expect(view.path()).toBe("/logs/pc");
    expect(fake.called("GET /api/audit").map((call) => call.query)).toEqual(
      ["security", "changes", "pc"].map((category) => ({ category, limit: "50" })),
    );
  });

  it("explain an event in its details, not in the list", async () => {
    withEvents();
    renderAt("/logs/pc");
    const time = await screen.findByRole("button", { name: /, details$/ });
    expect(screen.queryByText("conn-1")).toBeNull();
    fireEvent.click(time);
    const dialog = within(screen.getByRole("dialog", { name: "PC disconnected" }));
    expect(dialog.getByText("The connection was lost")).toBeDefined();
    expect(dialog.getByText("conn-1")).toBeDefined();
  });

  it("are where the old address of the audit log leads", async () => {
    withEvents();
    const view = renderAt("/logs/audit");
    expect(await rows("Security")).toHaveLength(1);
    expect(view.path()).toBe("/logs/security");
  });

  it("say so when there is nothing", async () => {
    api({ "GET /api/audit": () => json({ items: [], nextCursor: null }) });
    renderAt("/logs/changes");
    expect(await screen.findByText("Nothing has happened yet.")).toBeDefined();
  });
});
