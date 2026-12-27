import { existsSync, renameSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { GpuReading } from "../metrics/nvidia-smi.js";
import { readCharts, type ChartDays, type Charts } from "./charts.js";

// The history on the PC (DATA_MODEL "History on the PC"). Numbers, model names and codes only: never
// add a column for text of a prompt, an answer or an error.

export const SCHEMA_VERSION = 1;
export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_REQUEST_ROWS = 200_000;
export const BUCKET_MS = 5 * 60 * 1000;

/** How a request ended. */
export interface RequestEnd {
  readonly model: string;
  /** `stop`, `length`, `cancelled`, `disconnected` (the hub went away) or an error code. */
  readonly outcome: string;
  /** Null when Ollama did not say. */
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  /** From the request's arrival on the PC, so without the hub's queue. Null when there was none. */
  readonly firstTokenMs: number | null;
  readonly totalMs: number;
  readonly loadMs: number | null;
}

/** SQLite's result code without its details, or undefined for another error. */
export function sqliteCode(error: unknown): number | undefined {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" ? code & 0xff : undefined;
}

/** The file was written by a newer connector: it is left alone. */
export class NewerHistoryError extends Error {}

/** The file is damaged, or not a database. */
export class BrokenHistoryError extends Error {}

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
export const isBroken = (error: unknown): boolean => {
  const code = sqliteCode(error);
  return error instanceof BrokenHistoryError || code === SQLITE_CORRUPT || code === SQLITE_NOTADB;
};

const SCHEMA = `
  BEGIN;
  CREATE TABLE requests (
    id INTEGER PRIMARY KEY,
    ended_at INTEGER NOT NULL,
    model TEXT NOT NULL,
    outcome TEXT NOT NULL,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    first_token_ms INTEGER,
    total_ms INTEGER NOT NULL,
    load_ms INTEGER
  ) STRICT;
  CREATE INDEX requests_ended_at ON requests (ended_at);
  CREATE TABLE gpu_peaks (
    bucket_at INTEGER PRIMARY KEY,
    util_pct REAL,
    vram_used_mb REAL,
    vram_total_mb REAL,
    temp_c REAL,
    power_w REAL
  ) STRICT;
  PRAGMA user_version = ${String(SCHEMA_VERSION)};
  COMMIT;`;

const PEAKS = ["util_pct", "vram_used_mb", "vram_total_mb", "temp_c", "power_w"];
/** The higher of both; a value that is missing on one side does not hide the other. */
const higher = (c: string) =>
  `${c} = max(coalesce(${c}, excluded.${c}), coalesce(excluded.${c}, ${c}))`;

/** The SQLite file. Every method may throw; `HistoryRecorder` handles that. */
export class HistoryStore {
  private readonly insertRequest: StatementSync;
  private readonly upsertPeak: StatementSync;

  private constructor(private readonly db: DatabaseSync) {
    this.insertRequest = db.prepare(
      `INSERT INTO requests (ended_at, model, outcome, prompt_tokens, completion_tokens,
        first_token_ms, total_ms, load_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.upsertPeak = db.prepare(
      `INSERT INTO gpu_peaks (bucket_at, ${PEAKS.join(", ")}) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (bucket_at) DO UPDATE SET ${PEAKS.map(higher).join(", ")}`,
    );
  }

  static open(file: string): HistoryStore {
    // Writing blocks the connector, so it never waits long for a lock.
    const db = new DatabaseSync(file, { timeout: 100 });
    try {
      // Temporary data in memory: the container's file system is read-only.
      db.exec("PRAGMA temp_store = MEMORY; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
      const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if (version > SCHEMA_VERSION) throw new NewerHistoryError();
      if (version === 0) db.exec(SCHEMA);
      if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") {
        throw new BrokenHistoryError();
      }
      return new HistoryStore(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  addRequest(endedAt: number, r: RequestEnd): void {
    this.insertRequest.run(
      endedAt,
      r.model,
      r.outcome,
      r.promptTokens,
      r.completionTokens,
      r.firstTokenMs,
      r.totalMs,
      r.loadMs,
    );
  }

  /** Keeps the highest values of each 5 minutes. */
  addReading(at: number, r: GpuReading): void {
    this.upsertPeak.run(
      Math.floor(at / BUCKET_MS) * BUCKET_MS,
      r.utilPct ?? null,
      r.vramUsedMb ?? null,
      r.vramTotalMb ?? null,
      r.tempC ?? null,
      r.powerW ?? null,
    );
  }

  /** Deletes what is older than 30 days, and the oldest requests above the limit. */
  prune(now: number, maxRequests = MAX_REQUEST_ROWS): void {
    this.db.prepare("DELETE FROM requests WHERE ended_at < ?").run(now - KEEP_MS);
    this.db.prepare("DELETE FROM gpu_peaks WHERE bucket_at < ?").run(now - KEEP_MS);
    this.db
      .prepare("DELETE FROM requests WHERE id <= (SELECT max(id) FROM requests) - ?")
      .run(maxRequests);
  }

  charts(now: number, days: ChartDays, offsetMin: number): Charts {
    return readCharts(this.db, now, days, offsetMin);
  }

  close(): void {
    this.db.close();
  }
}

/** Puts a damaged file aside, in the place of an earlier one, so that a new one can be started. */
export function setAside(file: string): void {
  // SQLite keeps the newest changes in two files next to it. They must not meet the new file.
  for (const end of ["-wal", "-shm", ""]) {
    if (existsSync(file + end)) renameSync(file + end, `${file}.broken${end}`);
  }
}
