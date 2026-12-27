import { FailureLog, type Logger } from "../log.js";
import type { GpuProbe, GpuReading } from "../metrics/nvidia-smi.js";
import type { ChartDays, Charts } from "./charts.js";
import {
  HistoryStore,
  isBroken,
  NewerHistoryError,
  setAside,
  sqliteCode,
  type RequestEnd,
} from "./store.js";

export const READ_EVERY_MS = 30_000;
export const PRUNE_EVERY_MS = 60 * 60 * 1000;

export interface HistoryRecorderDeps {
  readonly file: string;
  readonly gpu: Pick<GpuProbe, "read">;
  readonly log: Logger;
  readonly now?: () => number;
}

/**
 * Writes the history on the PC. Nothing here throws: a full disk or a broken file costs the history,
 * never an answer.
 */
export class HistoryRecorder {
  private store: HistoryStore | undefined;
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly failures: FailureLog;
  private readonly now: () => number;
  private readAt = -Infinity;

  constructor(private readonly deps: HistoryRecorderDeps) {
    this.failures = new FailureLog(deps.log);
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.tidy();
    this.timers.push(
      setInterval(() => {
        // The reports to the hub read the card too, but only while it is connected.
        if (this.now() - this.readAt >= READ_EVERY_MS * 0.9) void this.deps.gpu.read();
      }, READ_EVERY_MS),
      setInterval(() => {
        this.tidy();
      }, PRUNE_EVERY_MS),
    );
  }

  /** A request ended on this PC. */
  request(end: RequestEnd): void {
    this.write((store) => {
      store.addRequest(this.now(), end);
    });
  }

  /** The graphics card was read, for whatever reason. */
  reading(reading: GpuReading): void {
    this.readAt = this.now();
    this.write((store) => {
      store.addReading(this.readAt, reading);
    });
  }

  /** Undefined when there is no history, or it cannot be read. */
  charts(days: ChartDays, offsetMin: number): Charts | undefined {
    if (this.store === undefined) return undefined;
    try {
      const charts = this.store.charts(this.now(), days, offsetMin);
      this.failures.ok("read", "the history can be read again");
      return charts;
    } catch (error) {
      this.failures.fail("read", { sqlite: sqliteCode(error) }, "could not read the history file");
      if (isBroken(error)) this.close();
      return undefined;
    }
  }

  stop(): void {
    for (const timer of this.timers.splice(0)) clearInterval(timer);
    this.close();
  }

  /** Opens the file if that failed before, and deletes what is too old. */
  private tidy(): void {
    this.store ??= this.open();
    this.write((store) => {
      store.prune(this.now());
    });
  }

  private open(): HistoryStore | undefined {
    const { file, log } = this.deps;
    try {
      let store: HistoryStore;
      try {
        store = HistoryStore.open(file);
      } catch (error) {
        if (!isBroken(error)) throw error;
        setAside(file);
        log.warn({}, "the history file was damaged; it is kept as .broken and a new one started");
        store = HistoryStore.open(file);
      }
      this.failures.ok("open", "the history file can be opened again");
      return store;
    } catch (error) {
      this.failures.fail(
        "open",
        { sqlite: sqliteCode(error) },
        error instanceof NewerHistoryError
          ? "the history file is from a newer version; storing no history"
          : "could not open the history file; storing no history",
      );
      return undefined;
    }
  }

  private write(task: (store: HistoryStore) => void): void {
    if (this.store === undefined) return;
    try {
      task(this.store);
      this.failures.ok("write", "the history is stored again");
    } catch (error) {
      this.failures.fail(
        "write",
        { sqlite: sqliteCode(error) },
        "could not write to the history file; answers are not affected",
      );
      // Opened again within an hour, which puts the damaged file aside.
      if (isBroken(error)) this.close();
    }
  }

  private close(): void {
    try {
      this.store?.close();
    } catch (error) {
      this.deps.log.debug({ sqlite: sqliteCode(error) }, "could not close the history file");
    }
    this.store = undefined;
  }
}
