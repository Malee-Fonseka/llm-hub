import type { AuthenticatedKey, SessionRecord } from "./services/ports.js";
import type { Settings } from "./settings.js";

/**
 * What the platform knows about a request. Checks use this and never a header of a certain platform: anywhere
 * else, the visitor could have written that header (SECURITY §3, §4, §8).
 */
export interface Visit {
  /** The visitor's address, if known. Failed logins are counted for it. */
  readonly ip: string | undefined;
  /** Where the site is, as its visitors see it: `https://llm-hub.example.com`. */
  readonly origin: string;
  /** False for plain http, except from a development host. */
  readonly secure: boolean;
}

/** Hono environment for every route and middleware of the Worker. */
export interface AppEnv {
  Bindings: Settings;
  Variables: {
    /** UUIDv7 of this request; also sent as `x-request-id`. */
    requestId: string;
    visit: Visit;
    /** The live login session, set by the session middleware (undefined without one). */
    session: SessionRecord | undefined;
    /** The verified API key, set by the `/v1` key check (undefined elsewhere). */
    apiKey: AuthenticatedKey | undefined;
  };
}
