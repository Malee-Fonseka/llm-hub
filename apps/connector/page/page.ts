import type { LiveState } from "../src/local/live.js";
import { h } from "./dom.js";
import { HistoryView } from "./history.js";
import { LiveView } from "./live.js";

/** Without an update for this long the page connects again: there should be one per second. */
export const LOST_AFTER_MS = 5_000;
export const RELOAD_CHARTS_MS = 5 * 60_000;
/** Coming back to the tab loads the charts again when they are older than this. */
const STALE_CHARTS_MS = 60_000;

/** Builds the page and keeps it up to date while it can be seen. Returns the function that ends it. */
export function startPage(root: HTMLElement): () => void {
  const live = new LiveView();
  const history = new HistoryView({ fetch: (url) => fetch(url) });
  root.append(
    h(
      "main",
      {},
      h(
        "header",
        {},
        h("h1", {}, "llm-hub on this PC"),
        h(
          "p",
          { class: "quiet" },
          "Only this PC can open this page. It never shows prompts or answers.",
        ),
      ),
      live.element,
      history.element,
    ),
  );

  let source: EventSource | undefined;
  let lost: ReturnType<typeof setTimeout> | undefined;
  let reload: ReturnType<typeof setInterval> | undefined;

  const connect = () => {
    source?.close();
    live.begin();
    source = new EventSource("/live");
    source.addEventListener("message", ({ data }) => {
      expectUpdate();
      // Safe: it is an update of this page's own connector, of the same version.
      live.update(JSON.parse(String(data)) as LiveState);
    });
    source.addEventListener("error", () => {
      live.lost();
    });
    expectUpdate();
  };
  /** The browser does not try again after a refusal, and may not notice that this PC has slept. */
  const expectUpdate = () => {
    clearTimeout(lost);
    lost = setTimeout(() => {
      live.lost();
      connect();
    }, LOST_AFTER_MS);
  };

  const stop = () => {
    source?.close();
    clearTimeout(lost);
    clearInterval(reload);
  };
  const start = () => {
    stop();
    connect();
    if (Date.now() - history.loadedAt >= STALE_CHARTS_MS) void history.load();
    reload = setInterval(() => void history.load(), RELOAD_CHARTS_MS);
  };
  // Nobody sees a hidden tab, and the card is read only while somebody watches.
  const onVisibility = () => {
    if (document.hidden) stop();
    else start();
  };
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    stop();
  };
}
