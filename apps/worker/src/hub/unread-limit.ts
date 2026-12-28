import { UNREAD_MAX_BYTES, UNREAD_TOTAL_MAX_BYTES } from "./config.js";

/** An answer on its way to a client. */
export interface UnreadAnswer {
  /** Bytes that wait for the client; 0 also when nobody will read them any more. */
  readonly unread: number;
  cutOff(): void;
}

/**
 * Nothing slows the PC down when a client does not read, so its answer waits in memory. This cuts off
 * the ones for which too much waits.
 */
export class UnreadLimit {
  /** Those that may have something waiting. */
  private readonly answers = new Set<UnreadAnswer>();

  /** Before more is written to `answer`: an answer in one piece may have any size. */
  check(answer: UnreadAnswer): void {
    this.answers.add(answer);
    let largest = answer;
    let total = 0;
    for (const other of this.answers) {
      const { unread } = other;
      if (unread === 0 && other !== answer) this.answers.delete(other);
      if (unread > largest.unread) largest = other;
      total += unread;
    }
    if (answer.unread > UNREAD_MAX_BYTES) answer.cutOff();
    else if (total > UNREAD_TOTAL_MAX_BYTES) largest.cutOff();
  }
}
