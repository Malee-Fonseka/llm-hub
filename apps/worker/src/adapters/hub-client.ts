import { hubStub, type HubBinding } from "./hub.js";
import { HttpHubClient } from "./http-hub-client.js";

/** `HubClient` over the NodeHub Durable Object stub (PROTO §9). */
export class DurableHubClient extends HttpHubClient {
  constructor(env: HubBinding) {
    super(() => hubStub(env));
  }
}
