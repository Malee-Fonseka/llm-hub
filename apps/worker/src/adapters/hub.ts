// The one NodeHub instance (ARCHITECTURE §3), reached through its Durable Object stub.

export const HUB_NAME = "primary";

/** Internal base URL for calls to the hub; the host is never resolved (DO `fetch`, PROTO §9). */
export const HUB_ORIGIN = "https://hub";

export function hubStub(env: Pick<Env, "NODE_HUB">): DurableObjectStub {
  return env.NODE_HUB.get(env.NODE_HUB.idFromName(HUB_NAME));
}
