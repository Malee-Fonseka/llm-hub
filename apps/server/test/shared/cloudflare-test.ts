import type { Hub } from "@llm-hub/worker/hub/hub";
import { nodeHub, sqlite } from "./cloudflare-workers.js";

// Takes the place of `cloudflare:test` when the Worker's tests run in Node (vitest.shared.config.ts). The tests look
// into the hub the way they look into the Durable Object, so this reaches for its private parts.

const inside = nodeHub as unknown as {
  hub: Hub<never>;
  readonly storage: {
    get(key: string): Promise<unknown>;
    deleteAlarm(): Promise<void>;
  };
  readonly sockets: ReadonlySet<unknown>;
  newHub(): Hub<never>;
  turn<T>(work: () => T | Promise<T>): Promise<T>;
};
const storage = Object.assign(Object.create(inside.storage) as typeof inside.storage, {
  getAlarm: async () => (await inside.storage.get("alarm")) ?? null,
  deleteAll: async () => {
    await inside.storage.deleteAlarm();
    sqlite.exec("DELETE FROM hub_state");
  },
});

export const runInDurableObject = <T>(
  _stub: unknown,
  work: (instance: unknown, context: unknown) => T | Promise<T>,
): Promise<T> =>
  inside.turn(() => work(inside.hub, { storage, getWebSockets: () => [...inside.sockets] }));

/** The hub forgets what it has in memory, and keeps its connections and its storage. */
export async function evictDurableObject(): Promise<void> {
  inside.hub = inside.newHub();
  await inside.hub.start();
}

export async function runDurableObjectAlarm(): Promise<boolean> {
  if ((await storage.getAlarm()) === null) return false;
  await inside.turn(() => inside.hub.alarm());
  return true;
}

export const createScheduledController = <T>(options: T): T => options;

export function createExecutionContext() {
  const works: Promise<unknown>[] = [];
  return { works, waitUntil: (work: Promise<unknown>) => works.push(work) };
}
export async function waitOnExecutionContext({
  works,
}: ReturnType<typeof createExecutionContext>): Promise<void> {
  await Promise.allSettled(works);
}
