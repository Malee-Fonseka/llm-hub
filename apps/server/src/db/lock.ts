import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY = 5;

export class DatabaseInUseError extends Error {
  constructor(file: string) {
    super(`Another llm-hub server uses ${file}`);
    this.name = "DatabaseInUseError";
  }
}

/**
 * Makes sure that one server at a time uses the database: queue, limits and the PC's connection are in its memory
 * (ADR-017). The lock is a transaction on an empty file next to it that never ends, so the system releases it with
 * the process, however that ends. Admin commands do not take part. Waiting blocks the process.
 */
export function lockDatabase(file: string, waitMs = 10_000): { release(): void } {
  const lock = new DatabaseSync(`${file}-lock`, { timeout: waitMs });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    const busy = error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY;
    throw busy ? new DatabaseInUseError(file) : error;
  }
  return {
    release: () => {
      lock.close();
    },
  };
}
