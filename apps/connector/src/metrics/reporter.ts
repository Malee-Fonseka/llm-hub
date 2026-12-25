import type { ConnectorFrameInput } from "@llm-hub/protocol";
import type { EngineAdapter, LoadedModel } from "../engine/adapter.js";
import { FailureLog, type Logger } from "../log.js";
import type { GpuProbe, GpuReading } from "./nvidia-smi.js";

/** Reports that the hub asks for, and the interval it sets, are at least this far apart. */
export const MIN_REPORT_GAP_MS = 5_000;
/** `setInterval` runs without a pause when the time is too long for it. */
const MAX_INTERVAL_MS = 60 * 60 * 1000;

export interface NodeReporterDeps {
  readonly engine: Pick<EngineAdapter, "listModels" | "loadedModels">;
  readonly gpu: Pick<GpuProbe, "read">;
  /** `HubClient.send`: false when not connected. */
  readonly send: (frame: ConnectorFrameInput) => boolean;
  readonly log: Logger;
  /** Test hook. */
  readonly minGapMs?: number;
}

/** The `node.metrics` GPU block: the reading without the name (the name travels in `hello`). */
export function gpuMetrics(reading: GpuReading): Omit<GpuReading, "name"> {
  const metrics = { ...reading };
  Reflect.deleteProperty(metrics, "name");
  return metrics;
}

/**
 * Runs `task`, never twice at the same time. A run that is already going may have read old values, so
 * a request during it waits for one more run, shared by all requests made meanwhile.
 */
class FreshRun {
  private running: Promise<void> | undefined;
  private following: Promise<void> | undefined;

  constructor(private readonly task: () => Promise<void>) {}

  /** Resolves when a run that started after this call has ended. */
  request(): Promise<void> {
    if (this.running === undefined) {
      this.running = this.task().finally(() => {
        this.running = undefined;
      });
      return this.running;
    }
    this.following ??= this.running.then(() => {
      this.following = undefined;
      return this.request();
    });
    return this.following;
  }

  /** Runs the task unless it is running already. */
  tick(): void {
    if (this.running === undefined) void this.request();
  }
}

/**
 * Sends `node.inventory` and `node.metrics` (CONNECTOR_PROTOCOL.md §5, §8): after `hello.ack` the
 * inventory once and metrics at once, then metrics every `metricsIntervalMs`; both on
 * `node.refresh` and after a model operation. An inventory that could not be read (engine not up yet)
 * is retried on each tick.
 */
export class NodeReporter {
  private timer: NodeJS.Timeout | undefined;
  /** Bumped on every start/stop, so results of a previous connection are dropped. */
  private generation = 0;
  private active = false;
  private inventorySent = false;
  private readonly inventory = new FreshRun(() => this.sendInventory());
  private readonly metrics = new FreshRun(() => this.sendMetrics());
  private readonly failures: FailureLog;
  private readonly minGapMs: number;
  private refreshedAt = -Infinity;
  /** A refresh that waits for the gap. */
  private nextRefresh: NodeJS.Timeout | undefined;

  constructor(private readonly deps: NodeReporterDeps) {
    this.minGapMs = deps.minGapMs ?? MIN_REPORT_GAP_MS;
    this.failures = new FailureLog(deps.log);
  }

  /** On `hello.ack`. */
  start(metricsIntervalMs: number): void {
    this.stop();
    this.active = true;
    this.inventorySent = false;
    this.refresh();
    this.timer = setInterval(
      () => {
        if (!this.inventorySent) this.inventory.tick();
        this.metrics.tick();
      },
      Math.min(Math.max(metricsIntervalMs, this.minGapMs), MAX_INTERVAL_MS),
    );
  }

  /** On `node.refresh`. Soon after another one it waits, and all that come meanwhile share one report. */
  refresh(): void {
    if (!this.active || this.nextRefresh !== undefined) return;
    const now = performance.now();
    const wait = this.refreshedAt + this.minGapMs - now;
    if (wait > 0) {
      this.nextRefresh = setTimeout(() => {
        this.nextRefresh = undefined;
        this.refresh();
      }, wait);
      return;
    }
    this.refreshedAt = now;
    void this.report();
  }

  /** After a model operation: at once, because those run one after another. Resolves once both were read after this call and sent (or could not be read). */
  async report(): Promise<void> {
    await Promise.all([this.inventory.request(), this.metrics.request()]);
  }

  /** On disconnect. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.nextRefresh);
    this.nextRefresh = undefined;
    this.active = false;
    this.generation += 1;
  }

  private async sendInventory(): Promise<void> {
    if (!this.active) return;
    const generation = this.generation;
    try {
      const models = await this.deps.engine.listModels();
      if (generation !== this.generation) return;
      this.failures.ok("inventory", "model inventory available again");
      if (this.deps.send({ type: "node.inventory", payload: { models } })) {
        this.inventorySent = true;
        this.deps.log.info({ models: models.length }, "sent model inventory");
      }
    } catch (error) {
      if (generation === this.generation) this.inventorySent = false;
      this.failures.fail(
        "inventory",
        { err: error instanceof Error ? error.message : String(error) },
        "could not read the model inventory; will retry",
      );
    }
  }

  private async sendMetrics(): Promise<void> {
    if (!this.active) return;
    const generation = this.generation;
    const [reading, loaded] = await Promise.all([this.deps.gpu.read(), this.loaded()]);
    if (generation !== this.generation) return;
    this.deps.send({
      type: "node.metrics",
      payload: { loaded, ...(reading === undefined ? {} : { gpu: gpuMetrics(reading) }) },
    });
  }

  private async loaded(): Promise<LoadedModel[]> {
    try {
      const models = await this.deps.engine.loadedModels();
      this.failures.ok("ps", "loaded-model list available again");
      return models;
    } catch (error) {
      this.failures.fail(
        "ps",
        { err: error instanceof Error ? error.message : String(error) },
        "could not read loaded models; reporting none",
      );
      return [];
    }
  }
}
