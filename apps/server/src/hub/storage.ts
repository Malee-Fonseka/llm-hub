import type { DatabaseSync } from "node:sqlite";
import type { HubStorage } from "@llm-hub/worker/hub/platform";
import { answer, transaction } from "../db/sqlite-d1.js";

/** The key of the alarm, next to the hub's own keys. */
const ALARM = "alarm";
/** `setTimeout` runs at once when the time is above 24.8 days. Too early is fine: the hub sets the alarm again. */
const LONGEST_WAIT_MS = 24 * 60 * 60_000;
const RETRY_MS = 60_000;

/**
 * What a Durable Object's storage does, as a table in the database file (DATA_MODEL). Every method has done
 * its work when it returns, so what waits for it goes on in the same turn (see `NodeHub`).
 */
export class SqliteHubStorage implements HubStorage {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly db: DatabaseSync,
    /** The alarm's time has come. After an error it is called again a minute later. */
    private readonly onAlarm: () => Promise<void>,
  ) {
    db.exec("CREATE TABLE IF NOT EXISTS hub_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    this.arm(); // the alarm of the last run
  }

  get<T>(key: string): Promise<T | undefined>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  get(key: string | string[]): Promise<unknown> {
    return answer(() => {
      if (typeof key === "string") return this.read(key);
      const found = key.map((k) => [k, this.read(k)] as const);
      return new Map(found.filter(([, value]) => value !== undefined));
    });
  }

  put(key: string, value: unknown): Promise<void>;
  put(entries: Record<string, unknown>): Promise<void>;
  put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    return answer(() => {
      this.write(typeof key === "string" ? { [key]: value } : key);
    });
  }

  delete(key: string): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  delete(key: string | string[]): Promise<boolean | number> {
    return answer(() => {
      const deleted = this.remove([key].flat());
      return typeof key === "string" ? deleted > 0 : deleted;
    });
  }

  list<T>(options: { prefix: string; reverse?: boolean }): Promise<Map<string, T>> {
    const { prefix, reverse = false } = options;
    return answer(() => {
      const rows = this.db
        .prepare(
          `SELECT key, value FROM hub_state WHERE substr(key, 1, length(:prefix)) = :prefix
           ORDER BY key ${reverse ? "DESC" : "ASC"}`,
        )
        .all({ prefix });
      return new Map(rows.map(({ key, value }) => [String(key), JSON.parse(String(value)) as T]));
    });
  }

  setAlarm(at: number): Promise<void> {
    return answer(() => {
      this.write({ [ALARM]: at });
      this.arm();
    });
  }

  deleteAlarm(): Promise<void> {
    return answer(() => {
      this.remove([ALARM]);
      this.arm();
    });
  }

  /** Before the database is closed. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private read(key: string): unknown {
    const row = this.db.prepare("SELECT value FROM hub_state WHERE key = ?").get(key);
    return row === undefined ? undefined : JSON.parse(String(row.value));
  }

  private remove(keys: readonly string[]): number {
    const statement = this.db.prepare("DELETE FROM hub_state WHERE key = ?");
    return transaction(this.db, () =>
      keys.reduce((sum, key) => sum + Number(statement.run(key).changes), 0),
    );
  }

  private write(entries: Record<string, unknown>): void {
    const statement = this.db.prepare(
      `INSERT INTO hub_state (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    );
    transaction(this.db, () => {
      for (const [key, value] of Object.entries(entries)) {
        statement.run(key, JSON.stringify(value));
      }
    });
  }

  /** The stored time stays until the hub changes it, so a stop while the alarm runs loses nothing. */
  private arm(atLeastMs = 0): void {
    clearTimeout(this.timer);
    const at = this.stopped ? undefined : this.read(ALARM);
    if (typeof at !== "number") return;
    const wait = Math.min(Math.max(at - Date.now(), atLeastMs), LONGEST_WAIT_MS);
    this.timer = setTimeout(() => {
      this.onAlarm().catch(() => {
        this.arm(RETRY_MS);
      });
    }, wait);
    this.timer.unref(); // no reason to keep the process alive
  }
}
