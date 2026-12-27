// The hub's request queue (ADR-011): two lanes, interactive (SPA chat) before api. In the api lane the
// callers (API keys) take turns, so one with many requests does not keep the others waiting. Pure.

export type Priority = "interactive" | "api";

interface Waiting<T> {
  readonly item: T;
  readonly caller: string;
}

export class PriorityQueue<T extends { readonly id: string }> {
  private readonly lanes: Record<Priority, Waiting<T>[]> = { interactive: [], api: [] };
  /** Caller → its last turn in the api lane. One small entry per API key of the installation. */
  private readonly lastTurn = new Map<string, number>();
  private turns = 0;

  /** `caller`: whose turn it uses in the api lane. */
  push(priority: Priority, item: T, caller = ""): void {
    this.lanes[priority].push({ item, caller });
  }

  /** What `shift` would return, left in place. */
  peek(): T | undefined {
    return this.next()?.item;
  }

  /** The next item: the oldest interactive one, else the oldest of the caller that waited longest for a turn. */
  shift(): T | undefined {
    const next = this.next();
    if (next === undefined) return undefined;
    if (this.lanes.interactive[0] === next) this.lanes.interactive.shift();
    else {
      this.lanes.api.splice(this.lanes.api.indexOf(next), 1);
      this.lastTurn.set(next.caller, ++this.turns);
    }
    return next.item;
  }

  private next(): Waiting<T> | undefined {
    const [chat] = this.lanes.interactive;
    if (chat !== undefined) return chat;
    const turnOf = ({ caller }: Waiting<T>) => this.lastTurn.get(caller) ?? 0;
    // Oldest first, so of one caller, or of several that never had a turn, the oldest wins.
    return this.lanes.api.reduce<Waiting<T> | undefined>(
      (best, w) => (best === undefined || turnOf(w) < turnOf(best) ? w : best),
      undefined,
    );
  }

  /** The queued item with this id, left in place. */
  get(id: string): T | undefined {
    return [...this.lanes.interactive, ...this.lanes.api].find(({ item }) => item.id === id)?.item;
  }

  /** Removes and returns the item with this id, if it is queued. It does not use up a turn. */
  remove(id: string): T | undefined {
    for (const lane of Object.values(this.lanes)) {
      const index = lane.findIndex(({ item }) => item.id === id);
      if (index !== -1) return lane.splice(index, 1)[0]?.item;
    }
    return undefined;
  }

  /** Removes and returns every item, interactive first. */
  drain(): T[] {
    const all = [...this.lanes.interactive.splice(0), ...this.lanes.api.splice(0)];
    return all.map(({ item }) => item);
  }

  /** How many requests of this caller wait in the api lane. */
  waitingOf(caller: string): number {
    return this.lanes.api.filter((w) => w.caller === caller).length;
  }

  get size(): number {
    return this.lanes.interactive.length + this.lanes.api.length;
  }
}
