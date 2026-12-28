// The one NodeHub instance (ARCHITECTURE §3), reached through its Durable Object stub.

export { HUB_ORIGIN } from "./http-hub-client.js";

export const HUB_NAME = "primary";

export interface HubBinding {
  readonly NODE_HUB: DurableObjectNamespace;
}

export function hubStub(env: HubBinding): DurableObjectStub {
  return env.NODE_HUB.get(env.NODE_HUB.idFromName(HUB_NAME));
}
