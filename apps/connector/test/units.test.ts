import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { Dispatcher } from "../src/dispatcher.js";
import { backoffDelay, DEFAULT_BACKOFF } from "../src/hub/backoff.js";
import { sessionAction } from "../src/hub/client.js";
import { Heartbeat } from "../src/hub/heartbeat.js";
import { captureLogger, TOKEN } from "./helpers.js";

describe("config", () => {
  const base = {
    HUB_URL: "wss://llm-hub.example.workers.dev/node/connect",
    NODE_TOKEN: TOKEN,
    NODE_ID: "laptop",
  };

  it("accepts a remote wss URL and applies defaults", () => {
    expect(loadConfig(base)).toEqual({
      ok: true,
      config: {
        hubUrl: base.HUB_URL,
        nodeToken: TOKEN,
        nodeId: "laptop",
        ollamaUrl: "http://ollama:11434",
        logLevel: "info",
        modelSources: [],
        parallelRequests: 1,
        localAddress: "127.0.0.1",
      },
    });
  });

  it("reads more places to download from, and refuses what is not a host", () => {
    const read = (MODEL_SOURCES: string) => loadConfig({ ...base, MODEL_SOURCES });
    expect(read(" Models.example.com, 192.168.1.5:5000,")).toMatchObject({
      ok: true,
      config: { modelSources: ["models.example.com", "192.168.1.5:5000"] },
    });
    for (const bad of ["http://x.test", "x.test/a", "*", "a.test b.test"]) {
      expect(read(bad)).toMatchObject({
        ok: false,
        problems: [expect.stringMatching(/^MODEL_SOURCES: must be host names/)],
      });
    }
  });

  it("opens the local page only with a port, and for this PC unless told otherwise", () => {
    const read = (more: Record<string, string>) => loadConfig({ ...base, ...more });
    expect(read({})).toMatchObject({ config: { localPort: undefined, localAddress: "127.0.0.1" } });
    expect(read({ LOCAL_PORT: "8799", LOCAL_ADDRESS: "0.0.0.0" })).toMatchObject({
      config: { localPort: 8799, localAddress: "0.0.0.0" },
    });
    expect(read({ LOCAL_PAGE: "0", LOCAL_PORT: "8799" })).toMatchObject({
      config: { localPort: undefined },
    });
    expect(read({ LOCAL_PAGE: "1", LOCAL_PORT: "8799" })).toMatchObject({
      config: { localPort: 8799 },
    });
    expect(read({ LOCAL_PAGE: "off" })).toEqual({
      ok: false,
      problems: ["LOCAL_PAGE: must be 0 or 1"],
    });
    for (const LOCAL_PORT of ["0", "65536", "-1", "80a"]) {
      expect(read({ LOCAL_PORT })).toEqual({
        ok: false,
        problems: ["LOCAL_PORT: must be a port number from 1 to 65535"],
      });
    }
    expect(read({ LOCAL_ADDRESS: "192.168.1.2" })).toMatchObject({ ok: false });
  });

  it("stores a history only when it knows where", () => {
    const read = (HISTORY_FILE?: string) => loadConfig({ ...base, HISTORY_FILE });
    expect(read("/data/history.db")).toMatchObject({ config: { historyFile: "/data/history.db" } });
    for (const none of [undefined, ""]) {
      expect(read(none)).toMatchObject({ ok: true, config: { historyFile: undefined } });
    }
  });

  it("reads how many requests run at once, from 1 to 8", () => {
    const read = (PARALLEL_REQUESTS: string) => loadConfig({ ...base, PARALLEL_REQUESTS });
    for (const [text, parallelRequests] of [
      ["", 1],
      ["1", 1],
      ["8", 8],
    ] as const) {
      expect(read(text)).toMatchObject({ ok: true, config: { parallelRequests } });
    }
    for (const bad of ["0", "9", "-1", "1.5", "two", "0x2"]) {
      expect(read(bad)).toEqual({
        ok: false,
        problems: ["PARALLEL_REQUESTS: must be a whole number from 1 to 8"],
      });
    }
  });

  it.each(["localhost:8787", "127.0.0.1:8787", "[::1]:8787", "host.docker.internal:8787"])(
    "accepts ws:// for the local host %s",
    (host) => {
      expect(loadConfig({ ...base, HUB_URL: `ws://${host}/node/connect` }).ok).toBe(true);
    },
  );

  it.each([
    "ws://llm-hub.example.workers.dev/node/connect",
    "ws://192.168.1.10:8787/node/connect",
    "https://llm-hub.example.workers.dev/node/connect",
    "not a url",
  ])("rejects HUB_URL %s", (url) => {
    const result = loadConfig({ ...base, HUB_URL: url });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toMatch(/^HUB_URL: /);
  });

  it("rejects a short token without printing it", () => {
    const secret = "short-secret-123";
    const result = loadConfig({ ...base, NODE_TOKEN: secret });
    expect(result).toEqual({ ok: false, problems: ["NODE_TOKEN: must be at least 32 characters"] });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("reports missing and empty variables as required", () => {
    const result = loadConfig({ HUB_URL: base.HUB_URL, NODE_TOKEN: "", NODE_ID: undefined });
    expect(result).toEqual({
      ok: false,
      problems: ["NODE_TOKEN: required", "NODE_ID: required"],
    });
  });

  it("rejects a bad LOG_LEVEL and a non-http OLLAMA_URL", () => {
    const result = loadConfig({ ...base, LOG_LEVEL: "loud", OLLAMA_URL: "ftp://x" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.split(":")[0])).toEqual(["OLLAMA_URL", "LOG_LEVEL"]);
    }
  });
});

describe("backoff", () => {
  const almostOne = () => 0.999_999;

  it("doubles from 1 s up to the 60 s cap (upper bound of the jitter)", () => {
    const delays = [0, 1, 2, 3, 4, 5, 6, 7, 30].map((n) => backoffDelay(n, almostOne));
    expect(delays).toEqual([999, 1999, 3999, 7999, 15999, 31999, 59999, 59999, 59999]);
  });

  it("uses full jitter: zero when random is 0, half the ceiling at 0.5", () => {
    expect(backoffDelay(3, () => 0)).toBe(0);
    expect(backoffDelay(3, () => 0.5)).toBe(4000);
  });

  it("never overflows for huge attempt numbers", () => {
    expect(backoffDelay(10_000, almostOne)).toBe(59_999);
    expect(DEFAULT_BACKOFF.stableResetMs).toBe(60_000);
  });
});

describe("heartbeat", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    vi.useFakeTimers();
    const sendPing = vi.fn();
    const onTimeout = vi.fn();
    const heartbeat = new Heartbeat({ intervalMs: 20_000, timeoutMs: 45_000, sendPing, onTimeout });
    heartbeat.start();
    return { heartbeat, sendPing, onTimeout };
  }

  it("pings every 20 s while pongs arrive", () => {
    const { heartbeat, sendPing, onTimeout } = setup();
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(20_000);
      heartbeat.pong();
    }
    expect(sendPing).toHaveBeenCalledTimes(5);
    expect(onTimeout).not.toHaveBeenCalled();
    heartbeat.stop();
  });

  it("times out 45 s after the first unanswered ping", () => {
    const { sendPing, onTimeout } = setup();
    vi.advanceTimersByTime(20_000 + 44_999);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    const pings = sendPing.mock.calls.length;
    vi.advanceTimersByTime(100_000);
    expect(sendPing).toHaveBeenCalledTimes(pings);
  });

  it("stops cleanly", () => {
    const { heartbeat, sendPing, onTimeout } = setup();
    heartbeat.stop();
    vi.advanceTimersByTime(200_000);
    expect(sendPing).not.toHaveBeenCalled();
    expect(onTimeout).not.toHaveBeenCalled();
  });
});

describe("session action", () => {
  it.each([
    [{ code: 1000, httpStatus: undefined }, "reconnect"],
    [{ code: 1006, httpStatus: undefined }, "reconnect"],
    [{ code: 4400, httpStatus: undefined }, "reconnect"],
    [{ code: 4408, httpStatus: undefined }, "reconnect"],
    [{ code: 4413, httpStatus: undefined }, "reconnect"],
    [{ code: 4401, httpStatus: undefined }, "exit"],
    [{ code: 4426, httpStatus: undefined }, "exit"],
    [{ code: 4000, httpStatus: undefined }, "stay_down"],
    [{ code: 1006, httpStatus: 401 }, "exit"],
    [{ code: 1006, httpStatus: 403 }, "exit"],
    [{ code: 1006, httpStatus: 404 }, "reconnect"],
    [{ code: 1006, httpStatus: 426 }, "reconnect"],
    [{ code: 1006, httpStatus: 503 }, "reconnect"],
  ] as const)("%o → %s", (end, action) => {
    expect(sessionAction(end)).toBe(action);
  });
});

describe("dispatcher", () => {
  const frame = { type: "node.refresh", ts: 1, payload: {} } as const;

  it("routes a frame to its handler and refuses a second handler", async () => {
    const { log } = captureLogger();
    const dispatcher = new Dispatcher(log);
    const handler = vi.fn();
    dispatcher.on("node.refresh", handler);
    dispatcher.dispatch(frame);
    await vi.waitFor(() => {
      expect(handler).toHaveBeenCalledWith(frame);
    });
    expect(() => {
      dispatcher.on("node.refresh", vi.fn());
    }).toThrow(/already registered/);
  });

  it("logs a failing handler instead of throwing", async () => {
    const { log, lines } = captureLogger();
    const dispatcher = new Dispatcher(log);
    dispatcher.on("node.refresh", () => Promise.reject(new Error("boom")));
    dispatcher.dispatch(frame);
    await vi.waitFor(() => {
      expect(lines.join("")).toContain("hub frame handler failed");
    });
  });

  it("runs every disconnect hook even if one throws", () => {
    const { log } = captureLogger();
    const dispatcher = new Dispatcher(log);
    const second = vi.fn();
    dispatcher.onDisconnect(() => {
      throw new Error("first fails");
    });
    dispatcher.onDisconnect(second);
    dispatcher.disconnected();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
