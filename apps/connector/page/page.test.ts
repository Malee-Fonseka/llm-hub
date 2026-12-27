// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Charts } from "../src/history/charts.js";
import type { LiveState } from "../src/local/live.js";
import { LOST_AFTER_MS, RELOAD_CHARTS_MS, startPage } from "./page.js";

const HOUR = 3_600_000;
const NOW = new Date(2026, 5, 10, 15, 30).getTime();
const FROM = new Date(2026, 5, 9, 16).getTime();
const EVIL = '<img src=x onerror="alert(1)">';

const LIVE: LiveState = {
  at: NOW,
  hub: { state: "connected", since: NOW - HOUR },
  gpu: {
    name: "Test Card",
    utilPct: 63.4,
    vramUsedMb: 3_072,
    vramTotalMb: 4_096,
    tempC: 71,
    powerW: 58.2,
  },
  loaded: [{ name: "small:1b", vramMb: 2_048, expiresAt: NOW + 290_000 }],
  running: [
    { model: "small:1b", startedAt: NOW - 12_000, firstTokenAt: NOW - 11_500, pieces: 1_234 },
    { model: "other:3b", startedAt: NOW - 2_000, firstTokenAt: null, pieces: 0 },
  ],
  errors: [
    { at: NOW - HOUR, source: "request", code: "ENGINE_OOM", model: "other:3b", count: 3 },
    { at: NOW - 2 * HOUR, source: "hub", code: "1006", count: 1 },
  ],
};
const IDLE: LiveState = { ...LIVE, running: [], loaded: [], errors: [] };

const CHARTS: Charts = {
  from: FROM,
  to: FROM + 24 * HOUR,
  stepMs: HOUR,
  gpuStepMs: 300_000,
  tokens: [
    { at: FROM, model: "small:1b", requests: 2, promptTokens: 100, completionTokens: 400 },
    { at: FROM, model: "other:3b", requests: 1, promptTokens: 10, completionTokens: 90 },
    { at: FROM + 5 * HOUR, model: "small:1b", requests: 1, promptTokens: 5, completionTokens: 45 },
  ],
  firstToken: [{ at: FROM, typicalMs: 180, slowestMs: 2_400 }],
  gpu: [
    { at: FROM, utilPct: 90, vramUsedMb: 2_048, vramTotalMb: 4_096, tempC: 70, powerW: 60 },
    {
      at: FROM + 300_000,
      utilPct: 40,
      vramUsedMb: 1_024,
      vramTotalMb: 4_096,
      tempC: 61,
      powerW: null,
    },
    {
      at: FROM + HOUR,
      utilPct: 10,
      vramUsedMb: null,
      vramTotalMb: null,
      tempC: null,
      powerW: null,
    },
  ],
};
const EMPTY: Charts = { ...CHARTS, tokens: [], firstToken: [], gpu: [] };

class FakeEventSource extends EventTarget {
  static open: FakeEventSource[] = [];
  constructor(readonly url: string) {
    super();
    FakeEventSource.open.push(this);
  }
  close(): void {
    FakeEventSource.open = FakeEventSource.open.filter((each) => each !== this);
  }
}
const send = (state: LiveState) => {
  for (const source of FakeEventSource.open) {
    source.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(state) }));
  }
};

let hidden = false;
let stop: () => void = () => undefined;
const history = vi.fn<(url: string) => Promise<Response>>();
const answers = (charts: Charts) => () => Promise.resolve(Response.json(charts));

/** The page as the browser builds it from index.html. */
async function open(): Promise<void> {
  const html = readFileSync("page/index.html", "utf8");
  const { head } = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.lang = "en";
  document.title = head.querySelector("title")?.textContent ?? "";
  document.body.replaceChildren();
  stop = startPage(document.body);
  await vi.advanceTimersByTimeAsync(0);
}
const show = async (visible: boolean) => {
  hidden = !visible;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
};

const card = (title: string): HTMLElement => {
  const found = [...document.querySelectorAll("h3")].find((h) => h.textContent === title);
  const element = found?.closest<HTMLElement>(".card");
  if (!element) throw new Error(`no card ${title}`);
  return element;
};
const text = (title: string) => card(title).textContent;
const chart = (title: string) => {
  const element = card(title).querySelector("svg");
  if (element === null) throw new Error(`no chart ${title}`);
  return element;
};
const rows = (title: string) =>
  [...card(title).querySelectorAll("tr")].map((row) =>
    [...row.children].slice(1).map((cell) => cell.textContent),
  );
const notices = () =>
  [...document.querySelectorAll(".notice")].map((n) => n.textContent).filter((t) => t !== "");
const click = async (label: string) => {
  [...document.querySelectorAll("button")].find((b) => b.textContent === label)?.click();
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", history);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  history.mockReset().mockImplementation(answers(CHARTS));
  hidden = false;
});
afterEach(() => {
  stop();
  FakeEventSource.open = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("now", () => {
  it("shows what the connector says", async () => {
    await open();
    expect(FakeEventSource.open.map(({ url }) => url)).toEqual(["/live"]);
    send(LIVE);
    expect(text("Connection to the cloud")).toMatch(/Connectedsince .*:30/);
    for (const part of ["Test Card", "63%", "3.0 GB of 4.0 GB", "71 °C", "58 W"]) {
      expect(card("Graphics card").textContent).toContain(part);
    }
    expect(text("Loaded models")).toContain("small:1b · 2.0 GB · unloads in 5 min");
    expect(text("Running requests")).toMatch(
      /small:1b · 12 s · first token after 0[.,]5 s · about 1\D?234 tokens so far/,
    );
    expect(text("Running requests")).toContain("other:3b · 2 s · no answer yet");
    expect(text("Last errors")).toContain(
      "The model did not fit into the graphics memory. other:3b · code ENGINE_OOM · 3 times",
    );
    expect(text("Last errors")).toContain("could not be reached. code 1006 · ");
    expect(notices()).toEqual([]);
  });

  it("the bars say the same as the numbers", async () => {
    await open();
    send(LIVE);
    const bars = [...document.querySelectorAll<HTMLElement>("[role=meter]")];
    expect(bars.map((bar) => bar.getAttribute("aria-valuenow"))).toEqual(["63.4", "3072"]);
    expect(bars.map((bar) => bar.querySelector("div")?.style.width)).toEqual(["63.4%", "75%"]);
  });

  it("nothing to do", async () => {
    await open();
    send(IDLE);
    expect(text("Loaded models")).toContain("None. The next request loads one first.");
    expect(text("Running requests")).toContain("None.");
    expect(text("Last errors")).toContain("None since the connector was started.");
  });

  it("no graphics card and no Ollama", async () => {
    await open();
    const none: LiveState = { ...LIVE, gpu: null, loaded: null };
    for (let i = 0; i < 3; i++) {
      send(none); // they are only being asked
      expect(text("Graphics card") + text("Loaded models")).toMatch(/^\D*Loading….*Loading…$/);
    }
    send(none);
    expect(text("Graphics card")).toContain("It cannot be read.");
    expect(text("Loaded models")).toContain("Ollama does not answer.");
    send({ ...LIVE, gpu: { utilPct: 5 } });
    expect(text("Graphics card")).toContain("Memory–Temperature–Power–");
  });

  it.each([
    ["connecting", /Not connected.*Trying again…/],
    ["replaced", /Replaced.*Another connector took over\. Restart this one/],
  ] as const)("the connection is %s", async (state, expected) => {
    await open();
    send({ ...LIVE, hub: { state, since: NOW } });
    expect(text("Connection to the cloud")).toMatch(expected);
  });

  it("names from outside stay text", async () => {
    await open();
    history.mockImplementation(
      answers({ ...CHARTS, tokens: CHARTS.tokens.map((t) => ({ ...t, model: EVIL })) }),
    );
    await click("7 days");
    send({
      ...LIVE,
      gpu: { name: EVIL },
      loaded: [{ name: EVIL, vramMb: 1 }],
      running: [{ model: EVIL, startedAt: NOW, firstTokenAt: null, pieces: 0 }],
      errors: [{ at: NOW, source: "request", code: EVIL, model: EVIL, count: 1 }],
    });
    chart("Tokens by model").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(document.querySelector("img")).toBeNull();
    for (const title of [
      "Graphics card",
      "Loaded models",
      "Running requests",
      "Last errors",
      "Tokens by model",
    ]) {
      expect(text(title)).toContain(EVIL);
    }
  });
});

describe("a connector that does not answer", () => {
  it("leaves the last values, marked as old, and is asked again", async () => {
    await open();
    send(LIVE);
    const [first] = FakeEventSource.open;
    await vi.advanceTimersByTimeAsync(LOST_AFTER_MS - 1);
    expect(notices()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(notices()[0]).toMatch(/does not answer\. These are the values from .*:30:00/);
    expect(document.querySelector(".old")).not.toBeNull();
    expect(text("Connection to the cloud")).toContain("Unknown");
    expect(text("Loaded models")).toContain("small:1b");
    expect(FakeEventSource.open).toHaveLength(1);
    expect(FakeEventSource.open[0]).not.toBe(first);
    send(LIVE);
    expect(notices()).toEqual([]);
    expect(document.querySelector(".old")).toBeNull();
    expect(text("Connection to the cloud")).toContain("Connected");
  });

  it("is noticed at once when the connection breaks, and asked until it answers", async () => {
    await open();
    for (let i = 0; i < 3; i++) {
      const [source] = FakeEventSource.open;
      source?.dispatchEvent(new Event("error"));
      expect(notices()).toEqual(["The connector does not answer. Trying again…"]);
      await vi.advanceTimersByTimeAsync(LOST_AFTER_MS);
      expect(FakeEventSource.open).not.toContain(source);
      expect(FakeEventSource.open).toHaveLength(1);
    }
    send(LIVE);
    expect(notices()).toEqual([]);
  });
});

describe("a hidden tab", () => {
  it("watches nothing until it is seen again", async () => {
    await open();
    await show(false);
    expect(FakeEventSource.open).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * RELOAD_CHARTS_MS);
    expect(FakeEventSource.open).toEqual([]);
    expect(history).toHaveBeenCalledTimes(1);
    await show(true);
    expect(FakeEventSource.open).toHaveLength(1);
    expect(history).toHaveBeenCalledTimes(2);
  });

  it("does not load the charts again right away", async () => {
    await open();
    await show(false);
    await show(true);
    expect(history).toHaveBeenCalledTimes(1);
  });

  it("opened in the background, starts when it is seen", async () => {
    hidden = true;
    await open();
    expect(FakeEventSource.open).toEqual([]);
    expect(history).not.toHaveBeenCalled();
    await show(true);
    expect(history).toHaveBeenCalledTimes(1);
  });
});

describe("history", () => {
  const offset = String(-new Date(NOW).getTimezoneOffset());

  it("asks for the period, in the time zone of the browser", async () => {
    await open();
    await click("30 days");
    await vi.advanceTimersByTimeAsync(RELOAD_CHARTS_MS);
    expect(history.mock.calls.map(([url]) => url)).toEqual(
      [1, 30, 30].map((days) => `/history?days=${String(days)}&offset=${offset}`),
    );
    const pressed = [...document.querySelectorAll("[aria-pressed=true]")];
    expect(pressed.map((b) => b.textContent)).toEqual(["30 days"]);
  });

  it("the tables have the numbers", async () => {
    await open();
    expect(rows("Tokens by model")).toEqual([
      ["Model", "Requests", "Question", "Answer"],
      ["small:1b", "2", "100", "400"],
      ["other:3b", "1", "10", "90"],
      ["small:1b", "1", "5", "45"],
    ]);
    expect(rows("Time to the first token")[1]?.join()).toMatch(/^0[.,]18 s,2[.,]4 s$/);
    expect(
      [...document.querySelectorAll(".card.wide table tr")].map((row) =>
        [...row.children].slice(1).map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["Use", "Memory", "Temperature", "Power"],
      ["90%", "50%", "70 °C", "60 W"],
      ["40%", "25%", "61 °C", "–"],
      ["10%", "–", "–", "–"],
    ]);
  });

  it("the bars are as high as the numbers", async () => {
    await open();
    const drawn = [...chart("Tokens by model").querySelectorAll("path")];
    expect(drawn).toHaveLength(3); // two models in the first hour, one in the sixth
    const tops = drawn.map((path) => {
      const [, bottom = "", top = "", r = "0"] =
        /^M[\d.]+ ([\d.]+)V([\d.]+)a([\d.]+)/.exec(path.getAttribute("d") ?? "") ?? [];
      return { bottom: Number(bottom), top: Number(top) - Number(r) };
    });
    // 600 tokens of a scale that ends at 600, over 188 px, from 196 up to 8.
    expect(tops[1]?.top).toBeCloseTo(8, 0);
    expect(tops[1]?.bottom).toBeCloseTo(196 - (188 * 500) / 600, 0);
    expect(tops[2]?.top).toBeCloseTo(196 - (188 * 50) / 600, 0);
  });

  it("a line has a gap where nothing was read", async () => {
    await open();
    const [, gpu] = [...document.querySelectorAll(".cards")].map((cards) =>
      cards.querySelector(".wide svg"),
    );
    expect(gpu?.querySelectorAll("polyline")).toHaveLength(2); // use and memory of two readings
    expect(gpu?.querySelectorAll("circle")).toHaveLength(1); // the one an hour later
  });

  it("the arrow keys go through the steps", async () => {
    await open();
    const tip = () => card("Tokens by model").querySelector(".tip")?.textContent ?? "";
    const press = (key: string, times = 1) => {
      for (let i = 0; i < times; i++) {
        chart("Tokens by model").dispatchEvent(new KeyboardEvent("keydown", { key }));
      }
    };
    expect(tip()).toBe("");
    press("ArrowLeft");
    expect(tip()).toMatch(/Nothing$/);
    press("ArrowLeft", 100);
    expect(tip()).toMatch(/500small:1b100other:3b$/);
    press("ArrowRight", 5);
    expect(tip()).toMatch(/50small:1b$/);
    press("Escape");
    expect(tip()).toBe("");
  });

  it("nothing yet", async () => {
    history.mockImplementation(answers(EMPTY));
    await open();
    expect(text("Tokens by model")).toContain("No tokens in this period.");
    expect(text("Time to the first token")).toContain("No answers in this period.");
    expect(document.querySelectorAll("svg, table")).toHaveLength(0);
    history.mockImplementation(answers(CHARTS));
    await click("7 days");
    expect(document.querySelectorAll("svg")).toHaveLength(3);
  });

  it("says why there is none, and keeps what it had", async () => {
    history.mockImplementation(() => Promise.resolve(Response.json({}, { status: 503 })));
    await open();
    expect(notices()).toEqual([
      "The connector stores no history, or cannot read it. Its log says why.",
    ]);
    history.mockImplementation(answers(CHARTS));
    await click("7 days");
    expect(notices()).toEqual([]);
    history.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await click("30 days");
    expect(notices()).toEqual(["The history could not be loaded: the connector does not answer."]);
    expect(document.querySelectorAll("svg")).toHaveLength(3);
  });

  it("a slow answer does not replace a newer one", async () => {
    await open();
    let late: (response: Response) => void = () => undefined;
    history.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await click("30 days");
    await click("7 days");
    late(Response.json(EMPTY));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelectorAll("svg")).toHaveLength(3);
  });
});

describe("for everybody", () => {
  it.each<[string, LiveState | undefined, Charts]>([
    ["with everything", LIVE, CHARTS],
    ["idle", IDLE, EMPTY],
    ["before the first update", undefined, CHARTS],
  ])("the page is accessible %s", async (_, state, charts) => {
    history.mockImplementation(answers(charts));
    await open();
    if (state !== undefined) send(state);
    for (const details of document.querySelectorAll("details")) details.open = true;
    vi.useRealTimers();
    const { violations } = await axe.run(document, {
      rules: { "color-contrast": { enabled: false } }, // calculated below
      resultTypes: ["violations"],
    });
    expect(violations.flatMap(({ id, nodes }) => nodes.map((n) => `${id}: ${n.html}`))).toEqual([]);
  });

  const css = readFileSync("page/page.css", "utf8");
  const [light = "", dark = ""] = [...css.matchAll(/:root \{([^}]*)\}/g)].map((m) => m[1]);
  const luminance = (theme: string, name: string) => {
    const hex = new RegExp(`--${name}: #([0-9a-f]{6});`).exec(theme)?.[1];
    if (hex === undefined) throw new Error(`no colour --${name}`);
    const [r = 0, g = 0, b = 0] = [0, 2, 4]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (theme: string, a: string, b: string) => {
    const [x, y] = [luminance(theme, a) + 0.05, luminance(theme, b) + 0.05];
    return Math.max(x, y) / Math.min(x, y);
  };

  it.each([
    ["light", light],
    ["dark", dark],
  ])("the %s colours can be read", (_, theme) => {
    for (const behind of ["background", "card", "muted"]) {
      expect(contrast(theme, "foreground", behind)).toBeGreaterThan(4.5);
      expect(contrast(theme, "muted-foreground", behind)).toBeGreaterThan(4.5);
    }
    expect(contrast(theme, "destructive", "card")).toBeGreaterThan(4.5);
    expect(contrast(theme, "control", "card")).toBeGreaterThan(3);
    expect(contrast(theme, "other", "card")).toBeGreaterThan(3);
  });
});
