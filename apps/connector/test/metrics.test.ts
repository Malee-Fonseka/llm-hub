import type { ConnectorFrameInput } from "@llm-hub/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError, type InventoryModel, type LoadedModel } from "../src/engine/adapter.js";
import { epochMsFrom, OllamaInventory, toShowInfo } from "../src/engine/ollama/inventory.js";
import { GpuProbe, parseNvidiaSmi, type GpuReading } from "../src/metrics/nvidia-smi.js";
import { NodeReporter } from "../src/metrics/reporter.js";
import {
  captureLogger,
  NVIDIA_SMI_LINE,
  showBody,
  sleep,
  startFakeOllama,
  tagEntry,
  type FakeOllama,
} from "./helpers.js";

const MODIFIED_AT = Date.UTC(2026, 11, 16, 6, 58, 12, 893);

function warnings(lines: string[]): string[] {
  return lines
    .map((l) => JSON.parse(l) as { level: number; msg: string })
    .filter((l) => l.level === 40)
    .map((l) => l.msg);
}

describe("parseNvidiaSmi", () => {
  it("parses this PC's real line", () => {
    expect(parseNvidiaSmi(NVIDIA_SMI_LINE)).toEqual({
      name: "NVIDIA GeForce GTX 1650",
      utilPct: 0,
      vramUsedMb: 0,
      vramTotalMb: 4096,
      tempC: 41.97,
      powerW: 11.93,
    });
  });

  it("leaves out [N/A], [Not Supported] and out-of-range fields", () => {
    expect(parseNvidiaSmi("GPU X, [N/A], 512, 4096, [Not Supported], [N/A]\n")).toEqual({
      name: "GPU X",
      vramUsedMb: 512,
      vramTotalMb: 4096,
    });
    expect(parseNvidiaSmi("GPU X, 140, -3, 4096, 900, -1")).toEqual({
      name: "GPU X",
      vramTotalMb: 4096,
    });
  });

  it("uses only the first GPU", () => {
    expect(parseNvidiaSmi("A, 10, 1, 2, 30, 4\nB, 90, 9, 9, 90, 9\n")).toMatchObject({
      name: "A",
      utilPct: 10,
    });
  });

  it.each(["", "\n\n", "No devices were found", "a, b"])("rejects %j", (output) => {
    expect(parseNvidiaSmi(output)).toBeUndefined();
  });
});

describe("GpuProbe", () => {
  it("returns undefined when nvidia-smi is missing, and warns once", async () => {
    const { log, lines } = captureLogger();
    const missing = Object.assign(new Error("spawn nvidia-smi ENOENT"), { code: "ENOENT" });
    const run = vi.fn<() => Promise<string>>(() => Promise.reject(missing));
    const probe = new GpuProbe(run, log);
    expect(await probe.read()).toBeUndefined();
    expect(await probe.read()).toBeUndefined();
    expect(warnings(lines)).toEqual(["nvidia-smi not found; sending no GPU metrics"]);

    run.mockImplementation(() => Promise.resolve(NVIDIA_SMI_LINE));
    expect(await probe.read()).toMatchObject({ vramTotalMb: 4096 });
    expect(lines.join("")).toContain("nvidia-smi works again");
  });

  it("returns undefined for a timeout or output it does not understand", async () => {
    const { log, lines } = captureLogger();
    const timeout = Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" });
    expect(await new GpuProbe(() => Promise.reject(timeout), log).read()).toBeUndefined();
    expect(await new GpuProbe(() => Promise.resolve("garbage"), log).read()).toBeUndefined();
    expect(warnings(lines)).toEqual(["nvidia-smi failed", "nvidia-smi output not understood"]);
  });
});

describe("Ollama inventory", () => {
  let ollama: FakeOllama;
  let inventory: OllamaInventory;
  let logLines: string[];

  beforeEach(async () => {
    ollama = await startFakeOllama();
    const { log, lines } = captureLogger();
    logLines = lines;
    inventory = new OllamaInventory(ollama.url, log);
  });

  afterEach(async () => {
    await ollama.close();
  });

  it("maps /api/tags and /api/show to the inventory shape", async () => {
    expect(await inventory.listModels()).toEqual<InventoryModel[]>([
      {
        name: "qwen3:1.7b",
        sizeBytes: 1_359_293_444,
        family: "qwen3",
        parameterSize: "2.0B",
        quantization: "Q4_K_M",
        contextLength: 40_960,
        capabilities: ["completion", "tools", "thinking"],
        modifiedAt: MODIFIED_AT,
      },
    ]);
    expect(ollama.showCalls).toEqual(["qwen3:1.7b"]);
  });

  it("reads the context length of each architecture", () => {
    expect(toShowInfo(showBody("llama", 131_072))).toMatchObject({ contextLength: 131_072 });
    expect(toShowInfo({ model_info: { "general.architecture": "gemma3" } })).toEqual({});
    expect(toShowInfo({ model_info: { "llama.context_length": 8192 } })).toEqual({});
    expect(toShowInfo({})).toEqual({});
  });

  it("caches /api/show per digest", async () => {
    await inventory.listModels();
    await inventory.listModels();
    expect(ollama.showCalls).toEqual(["qwen3:1.7b"]);

    ollama.tags = () => ({ body: { models: [tagEntry("qwen3:1.7b", { digest: "new" })] } });
    await inventory.listModels();
    expect(ollama.showCalls).toEqual(["qwen3:1.7b", "qwen3:1.7b"]);

    // A removed model leaves the cache: pulled again later, it is looked up again.
    ollama.tags = () => ({ body: { models: [] } });
    expect(await inventory.listModels()).toEqual([]);
    ollama.tags = () => ({ body: { models: [tagEntry("qwen3:1.7b", { digest: "new" })] } });
    await inventory.listModels();
    expect(ollama.showCalls).toHaveLength(3);
  });

  it("lists a model without details when /api/show fails, and retries next time", async () => {
    ollama.show = () => ({ status: 500, body: { error: "boom" } });
    const [model] = await inventory.listModels();
    expect(model).not.toHaveProperty("contextLength");
    expect(model).not.toHaveProperty("capabilities");
    expect(model).toMatchObject({ name: "qwen3:1.7b", family: "qwen3" });
    expect(warnings(logLines)).toEqual(["model details unavailable; listing it without them"]);

    ollama.show = () => ({ body: showBody() });
    expect((await inventory.listModels())[0]).toMatchObject({ contextLength: 40_960 });
  });

  it("skips a model with an unsupported name and trims long text fields", async () => {
    ollama.tags = () => ({
      body: {
        models: [
          tagEntry("bad name with spaces"),
          tagEntry("ok:1b", {
            modified_at: "not a date",
            details: {
              family: ` ${"f".repeat(200)} `,
              parameter_size: "",
              quantization_level: "Q8_0",
            },
          }),
        ],
      },
    });
    ollama.show = () => ({ body: { capabilities: ["", "x".repeat(100)] } });
    const models = await inventory.listModels();
    expect(models).toHaveLength(1);
    expect(models[0]).toEqual({
      name: "ok:1b",
      sizeBytes: 1_359_293_444,
      family: "f".repeat(128),
      quantization: "Q8_0",
      capabilities: ["x".repeat(64)],
      modifiedAt: 0,
    });
    expect(warnings(logLines)).toEqual(["skipping a model with an unsupported name"]);
    expect(logLines.join("")).not.toContain("bad name with spaces");
  });

  it.each([
    ["an HTTP error", { status: 500, body: "oops" }, false],
    ["an unexpected shape", { body: { models: "nope" } }, false],
  ])("throws ENGINE_ERROR for %s from /api/tags", async (_label, reply, retryable) => {
    ollama.tags = () => reply;
    await expect(inventory.listModels()).rejects.toMatchObject({ code: "ENGINE_ERROR", retryable });
  });

  it("throws a retryable ENGINE_ERROR when Ollama is unreachable", async () => {
    const { log } = captureLogger();
    const error: unknown = await new OllamaInventory("http://127.0.0.1:9", log)
      .listModels()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ code: "ENGINE_ERROR", retryable: true });
  });

  it("maps /api/ps to loaded models", async () => {
    ollama.ps = () => ({
      body: {
        models: [
          {
            name: "qwen3:1.7b",
            model: "qwen3:1.7b",
            size: 1_706_788_125,
            size_vram: 1_706_788_125,
            expires_at: "2026-12-18T05:22:43.12345Z",
          },
          // keep_alive -1: Ollama reports a far-future time.
          { name: "llama3.2:1b", size_vram: 0, expires_at: "2318-03-25T05:17:43Z" },
          { name: "no expiry" },
        ],
      },
    });
    expect(await inventory.loadedModels()).toEqual<LoadedModel[]>([
      { name: "qwen3:1.7b", vramMb: 1628, expiresAt: Date.UTC(2026, 11, 18, 5, 22, 43, 123) },
      { name: "llama3.2:1b", vramMb: 0, expiresAt: Date.UTC(2318, 2, 25, 5, 17, 43) },
    ]);
  });

  it("parses Ollama dates to epoch ms, rejecting the zero time", () => {
    expect(epochMsFrom("2026-12-16T06:58:12.893465406Z")).toBe(MODIFIED_AT);
    expect(epochMsFrom("2026-12-16T08:58:12.893+02:00")).toBe(MODIFIED_AT);
    expect(epochMsFrom("0001-01-01T00:00:00Z")).toBeUndefined();
    expect(epochMsFrom("garbage")).toBeUndefined();
    expect(epochMsFrom(undefined)).toBeUndefined();
  });
});

describe("NodeReporter", () => {
  const model: InventoryModel = { name: "qwen3:1.7b", sizeBytes: 1, modifiedAt: 1 };
  const reading: GpuReading = { name: "GPU", utilPct: 5, vramUsedMb: 10, vramTotalMb: 4096 };

  function setup(minGapMs = 0) {
    const { log, lines } = captureLogger();
    const sent: ConnectorFrameInput[] = [];
    const engine = {
      listModels: vi.fn(() => Promise.resolve([model])),
      loadedModels: vi.fn(() =>
        Promise.resolve<LoadedModel[]>([{ name: "qwen3:1.7b", vramMb: 1600 }]),
      ),
    };
    const gpu = { read: vi.fn(() => Promise.resolve<GpuReading | undefined>(reading)) };
    const reporter = new NodeReporter({
      engine,
      gpu,
      send: (frame) => {
        sent.push(frame);
        return true;
      },
      log,
      minGapMs,
    });
    const ofType = (type: string) => sent.filter((f) => f.type === type);
    return { reporter, sent, engine, gpu, lines, ofType };
  }

  let current: NodeReporter | undefined;
  afterEach(() => {
    current?.stop();
  });

  it("reads again for a report that was asked for during a reading", async () => {
    const { reporter, engine, ofType } = setup();
    current = reporter;
    let answer: ((models: InventoryModel[]) => void) | undefined;
    engine.listModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    reporter.start(60_000);
    const reported = Promise.all([reporter.report(), reporter.report()]);
    answer?.([]); // what the list was before
    await reported;
    expect(ofType("node.inventory").map((f) => f.payload)).toEqual([
      { models: [] },
      { models: [model] },
    ]);
  });

  it("tries again on the next tick after a report that failed", async () => {
    const { reporter, engine, ofType } = setup();
    current = reporter;
    reporter.start(20);
    await reporter.report();
    const before = ofType("node.inventory").length;
    engine.listModels.mockRejectedValueOnce(new Error("down"));
    await reporter.report();
    await vi.waitFor(() => {
      expect(ofType("node.inventory")).toHaveLength(before + 1);
    });
  });

  it("sends the inventory and metrics at once, then metrics every interval", async () => {
    const { reporter, sent, ofType } = setup();
    current = reporter;
    reporter.start(30);
    await vi.waitFor(() => {
      expect(sent.length).toBeGreaterThanOrEqual(2);
    });
    expect(sent.slice(0, 2)).toEqual([
      { type: "node.inventory", payload: { models: [model] } },
      {
        type: "node.metrics",
        payload: {
          loaded: [{ name: "qwen3:1.7b", vramMb: 1600 }],
          gpu: { utilPct: 5, vramUsedMb: 10, vramTotalMb: 4096 },
        },
      },
    ]);
    await vi.waitFor(() => {
      expect(ofType("node.metrics").length).toBeGreaterThanOrEqual(3);
    });
    expect(ofType("node.inventory")).toHaveLength(1);
  });

  it("retries the inventory on each tick until Ollama answers, warning once", async () => {
    const { reporter, engine, lines, ofType } = setup();
    current = reporter;
    engine.listModels.mockRejectedValue(
      new EngineError("ENGINE_ERROR", "engine unreachable", true),
    );
    reporter.start(20);
    await vi.waitFor(() => {
      expect(engine.listModels.mock.calls.length).toBeGreaterThanOrEqual(3);
    });
    expect(ofType("node.inventory")).toHaveLength(0);
    expect(warnings(lines)).toEqual(["could not read the model inventory; will retry"]);

    engine.listModels.mockResolvedValue([model]);
    await vi.waitFor(() => {
      expect(ofType("node.inventory")).toHaveLength(1);
    });
    const calls = engine.listModels.mock.calls.length;
    await sleep(60);
    expect(engine.listModels.mock.calls.length).toBe(calls);
  });

  it("sends metrics without gpu and with no loaded models when those fail", async () => {
    const { reporter, engine, gpu, lines, ofType } = setup();
    current = reporter;
    gpu.read.mockResolvedValue(undefined);
    engine.loadedModels.mockRejectedValue(new EngineError("ENGINE_ERROR", "HTTP 500", false));
    reporter.start(1_000);
    await vi.waitFor(() => {
      expect(ofType("node.metrics")).toEqual([{ type: "node.metrics", payload: { loaded: [] } }]);
    });
    expect(warnings(lines)).toEqual(["could not read loaded models; reporting none"]);
  });

  it("sends both on refresh, but only while started", async () => {
    const { reporter, sent, ofType } = setup();
    current = reporter;
    reporter.refresh();
    await sleep(20);
    expect(sent).toEqual([]);
    reporter.start(10_000);
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    reporter.refresh();
    await vi.waitFor(() => {
      expect(ofType("node.inventory")).toHaveLength(2);
      expect(ofType("node.metrics")).toHaveLength(2);
    });
  });

  it("does not report more often than the gap, however often the hub asks", async () => {
    const { reporter, engine, gpu } = setup(100);
    current = reporter;
    reporter.start(1);
    for (let i = 0; i < 50; i++) reporter.refresh();
    await sleep(60);
    expect(gpu.read).toHaveBeenCalledTimes(1);
    // One more for all that asked meanwhile, and one of the interval.
    await sleep(90);
    expect(engine.listModels).toHaveBeenCalledTimes(2);
    expect(gpu.read.mock.calls.length).toBeLessThanOrEqual(3);
    // A connection that is lost and comes back at once does not start again from zero.
    reporter.refresh();
    reporter.stop();
    reporter.start(60_000);
    await sleep(20);
    expect(engine.listModels).toHaveBeenCalledTimes(2);
  });

  it("survives an interval that is too long for a timer", async () => {
    const { reporter, gpu } = setup();
    current = reporter;
    reporter.start(2 ** 40);
    await sleep(50);
    expect(gpu.read).toHaveBeenCalledTimes(1);
  });

  it("stops on disconnect and drops results that arrive afterwards", async () => {
    const { reporter, sent, engine } = setup();
    current = reporter;
    let release: (() => void) | undefined;
    engine.listModels.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve([model]);
          };
        }),
    );
    reporter.start(20);
    await vi.waitFor(() => {
      expect(release).toBeDefined();
    });
    reporter.stop();
    const before = sent.length;
    release?.();
    await sleep(80);
    expect(sent.filter((f) => f.type === "node.inventory")).toHaveLength(0);
    expect(sent).toHaveLength(before);
  });

  it("skips a tick while the previous collection is still running", async () => {
    const { reporter, gpu } = setup();
    current = reporter;
    gpu.read.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(reading);
          }, 100);
        }),
    );
    reporter.start(10);
    await sleep(80);
    expect(gpu.read).toHaveBeenCalledTimes(1);
  });
});
