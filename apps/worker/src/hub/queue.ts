// The hub's request queue (ADR-011): two FIFO lanes, interactive (SPA chat) before api. Pure.

export type Priority = "interactive" | "api";

export class PriorityQueue<T extends { readonly id: string }> {
  private readonly lanes: Record<Priority, T[]> = { interactive: [], api: [] };

  push(priority: Priority, item: T): void {
    this.lanes[priority].push(item);
  }

  /** The next item: the oldest interactive one, else the oldest api one. */
  shift(): T | undefined {
    return this.lanes.interactive.shift() ?? this.lanes.api.shift();
  }

  /** What `shift` would return, left in place. */
  peek(): T | undefined {
    return this.lanes.interactive[0] ?? this.lanes.api[0];
  }

  /** The queued item with this id, left in place. */
  get(id: string): T | undefined {
    return (
      this.lanes.interactive.find((i) => i.id === id) ?? this.lanes.api.find((i) => i.id === id)
    );
  }

  /** Removes and returns the item with this id, if it is queued. */
  remove(id: string): T | undefined {
    for (const lane of Object.values(this.lanes)) {
      const index = lane.findIndex((item) => item.id === id);
      if (index !== -1) return lane.splice(index, 1)[0];
    }
    return undefined;
  }

  /** Removes and returns every item, interactive first. */
  drain(): T[] {
    return [...this.lanes.interactive.splice(0), ...this.lanes.api.splice(0)];
  }

  get size(): number {
    return this.lanes.interactive.length + this.lanes.api.length;
  }
}
