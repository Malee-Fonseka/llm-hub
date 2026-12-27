import type { LiveState } from "../src/local/live.js";
import { h, show, type Child } from "./dom.js";
import {
  errorText,
  formatClock,
  formatDateTime,
  formatDegrees,
  formatMemory,
  formatPercent,
  formatSeconds,
  NONE,
  unloadText,
} from "./text.js";

/** So many updates may still come without the card and Ollama: they are asked when somebody looks. */
const FIRST_UPDATES = 3;

/** The part of the page that changes every second. */
export class LiveView {
  readonly element: HTMLElement;
  private readonly notice = h("p", { class: "notice", role: "status" });
  private readonly cards = h("div", { class: "cards" });
  private last: LiveState | undefined;
  private updates = 0;

  constructor() {
    this.element = h(
      "section",
      { "aria-labelledby": "now" },
      h("h2", { id: "now" }, "Now"),
      this.notice,
      this.cards,
    );
    show(this.cards, h("p", { class: "quiet" }, "Loading…"));
  }

  /** A new connection begins. */
  begin(): void {
    this.updates = 0;
  }

  update(state: LiveState): void {
    this.last = state;
    this.updates++;
    this.element.classList.remove("old");
    show(this.notice);
    show(this.cards, ...cards(state, true, this.updates <= FIRST_UPDATES));
  }

  /** The connector does not answer. What it said last stays, marked as old. */
  lost(): void {
    const { last } = this;
    this.element.classList.add("old");
    show(
      this.notice,
      "The connector does not answer. ",
      last === undefined ? "" : `These are the values from ${formatClock(last.at)}. `,
      "Trying again…",
    );
    if (last === undefined) show(this.cards);
    else show(this.cards, ...cards(last, false, false));
  }
}

const card = (title: string, ...children: Child[]) =>
  h("div", { class: "card" }, h("h3", {}, title), ...children);
const quiet = (text: string) => h("p", { class: "quiet" }, text);

function cards(state: LiveState, current: boolean, asking: boolean): HTMLElement[] {
  return [
    card("Connection to the cloud", connection(state, current)),
    gpuCard(state, asking),
    card("Loaded models", loadedModels(state, asking)),
    card("Running requests", runningRequests(state)),
    errorsCard(state),
  ];
}

function connection({ hub }: LiveState, current: boolean): HTMLElement {
  if (!current) return h("p", {}, badge("Unknown", ""));
  const since = `since ${formatDateTime(hub.since)}`;
  switch (hub.state) {
    case "connected":
      return h("p", {}, badge("Connected", "good"), since);
    case "connecting":
      return h("p", {}, badge("Not connected", "bad"), `${since}. Trying again…`);
    case "replaced":
      return h(
        "p",
        {},
        badge("Replaced", "bad"),
        `${since}. Another connector took over. Restart this one to connect again.`,
      );
  }
}
const badge = (text: string, kind: string) => h("span", { class: `badge ${kind}`.trim() }, text);

function gpuCard({ gpu }: LiveState, asking: boolean): HTMLElement {
  if (gpu === null) return card("Graphics card", quiet(asking ? "Loading…" : "It cannot be read."));
  const { utilPct, vramUsedMb: used, vramTotalMb: total, tempC, powerW } = gpu;
  const memory =
    used === undefined
      ? NONE
      : formatMemory(used) + (total === undefined ? "" : ` of ${formatMemory(total)}`);
  return card(
    "Graphics card",
    gpu.name === undefined ? null : quiet(gpu.name),
    h(
      "dl",
      { class: "readings" },
      reading(
        "Use",
        utilPct === undefined ? NONE : formatPercent(utilPct),
        meter("Use", utilPct, 100),
      ),
      reading("Memory", memory, meter("Memory", used, total)),
      reading("Temperature", tempC === undefined ? NONE : formatDegrees(tempC)),
      reading("Power", powerW === undefined ? NONE : `${String(Math.round(powerW))} W`),
    ),
  );
}
const reading = (label: string, value: string, bar: Child = null) =>
  h("div", {}, h("dt", { class: "quiet" }, label), h("dd", {}, value, bar));

/** A bar for a value of a known maximum. The text beside it says the same. */
function meter(label: string, value: number | undefined, max: number | undefined): Child {
  if (value === undefined || max === undefined || max <= 0) return null;
  const now = Math.min(max, Math.max(0, value));
  return h(
    "div",
    {
      class: "meter",
      role: "meter",
      "aria-label": label,
      "aria-valuemin": 0,
      "aria-valuemax": max,
      "aria-valuenow": now,
    },
    h("div", { style: `width: ${String((now / max) * 100)}%` }),
  );
}

function loadedModels({ loaded, at }: LiveState, asking: boolean): HTMLElement {
  if (loaded === null) return quiet(asking ? "Loading…" : "Ollama does not answer.");
  if (loaded.length === 0) return quiet("None. The next request loads one first.");
  return h(
    "ul",
    { class: "list" },
    ...loaded.map(({ name, vramMb, expiresAt }) =>
      item(name, formatMemory(vramMb), unloadText(expiresAt, at)),
    ),
  );
}

function runningRequests({ running, at }: LiveState): HTMLElement {
  if (running.length === 0) return quiet("None.");
  return h(
    "ul",
    { class: "list" },
    ...running.map(({ model, startedAt, firstTokenAt, pieces }) =>
      item(
        model,
        `${String(Math.max(0, Math.round((at - startedAt) / 1000)))} s`,
        firstTokenAt === null
          ? "no answer yet"
          : `first token after ${formatSeconds(Math.max(0, firstTokenAt - startedAt))}`,
        firstTokenAt === null ? null : `about ${pieces.toLocaleString()} tokens so far`,
      ),
    ),
  );
}

function errorsCard({ errors }: LiveState): HTMLElement {
  const list = card(
    "Last errors",
    errors.length === 0
      ? quiet("None since the connector was started.")
      : h(
          "ul",
          { class: "list" },
          ...errors.map((error) =>
            h(
              "li",
              {},
              errorText(error),
              h(
                "span",
                { class: "quiet" },
                ` ${[
                  error.model ?? null,
                  `code ${error.code}`,
                  error.count > 1 ? `${error.count.toLocaleString()} times` : null,
                  formatDateTime(error.at),
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}`,
              ),
            ),
          ),
        ),
  );
  list.classList.add("wide");
  return list;
}

const item = (name: string, ...facts: (string | null)[]) =>
  h(
    "li",
    {},
    h("span", { class: "name" }, name),
    h(
      "span",
      { class: "quiet" },
      ...facts.filter((fact) => fact !== null).map((fact) => ` · ${fact}`),
    ),
  );
