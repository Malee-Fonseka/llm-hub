import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NodeStatus } from "@/lib/dashboard-api";
import { BUCKET, NODE } from "./dashboard-data";
import { apiError, fakeApi, FULL, json, meAs, type Call } from "./fake-api";
import { renderAt } from "./render";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

const DAY = 86_400_000;
const TOTALS = {
  requests: 12,
  errors: 3,
  cancelled: 0,
  promptTokens: 700,
  completionTokens: 300,
  coldStarts: 0,
  avgTokensPerSec: 40,
};

/** A dashboard with data; `node` can change between polls. */
function dashboard(options: { node?: () => Response; more?: Parameters<typeof fakeApi>[0] } = {}) {
  return fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/node": options.node ?? (() => json(NODE)),
    "GET /api/usage/summary": () =>
      json({ buckets: [{ ...TOTALS, key: "2026-12-20" }], totals: TOTALS }),
    ...options.more,
  });
}

/** The value next to a label in a `dl`. */
const valueOf = (label: string) =>
  screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;

const node = (values: Partial<NodeStatus>) => ({ node: () => json({ ...NODE, ...values }) });

describe("the PC card", () => {
  it("shows the readings, the loaded model and the queue", async () => {
    dashboard(node({ queue: { inFlight: 1, waiting: 2 } }));
    renderAt("/");
    expect(await screen.findByText("Online")).toBeDefined();
    expect(valueOf("GPU use")).toBe("35%");
    expect(valueOf("GPU memory")).toBe("2.0 GB of 4.0 GB");
    expect(valueOf("Temperature")).toBe("51 °C");
    expect(valueOf("Queue")).toBe("1 running, 2 waiting");
    expect(valueOf("Loaded models")).toBe("qwen3:1.7b · 1.6 GB");
    const meter = screen.getByRole("meter", { name: "GPU memory" });
    expect(meter.getAttribute("aria-valuenow")).toBe("2048");
  });

  it("shows missing readings as unknown, not as zero", async () => {
    dashboard(node({ metrics: { receivedAt: 1, gpu: { vramUsedMb: 0 } }, loadedModels: [] }));
    renderAt("/");
    await screen.findByText("Online");
    expect(valueOf("GPU use")).toBe("–");
    expect(valueOf("GPU memory")).toBe("0.0 GB");
    expect(valueOf("Temperature")).toBe("–");
    expect(valueOf("Loaded models")).toContain("None");
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("does not promise to load a model while paused", async () => {
    dashboard(node({ paused: true, loadedModels: [] }));
    renderAt("/");
    await screen.findByText("Paused");
    expect(valueOf("Loaded models")).toBe("None");
  });

  it("does not claim that nothing is loaded before the first report", async () => {
    dashboard(node({ metrics: null, loadedModels: [] }));
    renderAt("/");
    expect(await screen.findByText("Waiting for its first report")).toBeDefined();
    expect(valueOf("Loaded models")).toBe("–");
  });

  it("shows an offline PC without readings", async () => {
    dashboard(node({ online: false, metrics: null, loadedModels: [] }));
    renderAt("/");
    expect(await screen.findByText("Offline")).toBeDefined();
    expect(screen.getByText(/^Last seen /)).toBeDefined();
    expect(screen.queryByText("GPU use", { selector: "dt" })).toBeNull();
  });

  it("asks every 10 seconds, and says when the numbers are old", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let answer = () => json(NODE);
    const api = dashboard({ node: () => answer() });
    renderAt("/");
    await screen.findByText("Online");
    answer = () => apiError(500, "internal");
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    expect(api.called("GET /api/node").length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText(/^Not updated since /)).toBeDefined();
    expect(screen.getByText("Online")).toBeDefined();
  });
});

describe("the pause switch", () => {
  const PAUSED = { ...NODE, paused: true, unloadPending: true };

  it("pauses only after the confirmation, and shows what happens next", async () => {
    const api = dashboard({
      more: {
        "POST /api/node/pause": () => json({ ...PAUSED, queue: { inFlight: 1, waiting: 0 } }),
      },
    });
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Pause your PC?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.called("POST /api/node/pause")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Pause" }),
    );
    expect(
      await screen.findByText("Finishing 1 request, then freeing the GPU memory."),
    ).toBeDefined();
    expect(screen.getByText("Paused")).toBeDefined();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.called("POST /api/node/pause")).toHaveLength(1);
  });

  it("keeps the dialog open with the reason when pausing fails", async () => {
    dashboard({ more: { "POST /api/node/pause": () => apiError(500, "internal") } });
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Pause" }));
    expect(await within(dialog).findByText(/went wrong on the server/)).toBeDefined();
    expect(screen.queryByText("Paused")).toBeNull();
  });

  it("resumes at once, or says why not", async () => {
    let answer = apiError(500, "internal");
    dashboard({ node: () => json(PAUSED), more: { "POST /api/node/resume": () => answer } });
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect(await screen.findByText(/went wrong on the server/)).toBeDefined();
    answer = json(NODE);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(await screen.findByRole("button", { name: "Pause" })).toBeDefined();
    expect(screen.queryByText("Paused")).toBeNull();
  });
});

describe("usage", () => {
  const periodOf = ({ query }: Call) => Number(query.to) - Number(query.from);

  it("shows today's numbers from midnight on", async () => {
    const api = dashboard();
    renderAt("/");
    await screen.findByText("Requests", { selector: "dt" });
    expect(valueOf("Requests")).toBe("12");
    expect(valueOf("Tokens")).toBe("1,000");
    expect(valueOf("Error rate")).toBe("25%");
    const [call] = api.called("GET /api/usage/summary");
    expect(call?.query).toMatchObject({
      groupBy: "day",
      utcOffset: String(0 - new Date().getTimezoneOffset()),
    });
    expect(call === undefined ? 0 : periodOf(call)).toBe(DAY);
  });

  it("shows the chart's numbers as a table too", async () => {
    dashboard();
    renderAt("/");
    const table = await screen.findByRole("table", { name: "Requests per day", hidden: true });
    const cells = within(table).getAllByRole("cell", { hidden: true });
    expect(cells.map((cell) => cell.textContent)).toEqual(["Dec 20", "9", "3", "0"]);
  });

  it("reads another period when it is chosen, and the same one again on refresh", async () => {
    const api = dashboard();
    renderAt("/");
    // Today's numbers come from the same address, for one day.
    const asked = () =>
      api
        .called("GET /api/usage/summary")
        .map(periodOf)
        .filter((period) => period !== DAY);
    const table = () => screen.findByRole("table", { name: "Requests per day", hidden: true });
    await table();
    expect(asked()).toEqual([7 * DAY]);
    fireEvent.change(screen.getByLabelText("Usage period"), { target: { value: "90" } });
    await waitFor(() => {
      expect(asked()).toEqual([7 * DAY, 90 * DAY]);
    });
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Refresh chart" }));
    await waitFor(() => {
      expect(asked()).toEqual([7 * DAY, 90 * DAY, 90 * DAY]);
    });
  });

  it("says so when there is nothing to show", async () => {
    const nothing = { buckets: [{ ...BUCKET, key: "2026-12-20" }], totals: BUCKET };
    dashboard({ more: { "GET /api/usage/summary": () => json(nothing) } });
    renderAt("/");
    expect(await screen.findByText("No requests in this period.")).toBeDefined();
    expect(valueOf("Error rate")).toBe("–");
  });

  it("keeps the rest working when the chart fails, and can try again", async () => {
    let broken = true;
    const usage = { buckets: [{ ...TOTALS, key: "2026-12-20" }], totals: TOTALS };
    dashboard({
      more: {
        "GET /api/usage/summary": (call: Call) =>
          broken && periodOf(call) !== DAY ? apiError(500, "internal") : json(usage),
      },
    });
    renderAt("/");
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(await screen.findByText("Online")).toBeDefined();
    expect(valueOf("Requests")).toBe("12");
    broken = false;
    fireEvent.click(retry);
    expect(
      await screen.findByRole("table", { name: "Requests per day", hidden: true }),
    ).toBeDefined();
  });
});
