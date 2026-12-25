import type { AuthenticatedKey, SessionRecord } from "./services/ports.js";

/** Hono environment for every route and middleware of the Worker. */
export interface AppEnv {
  Bindings: Env;
  Variables: {
    /** UUIDv7 of this request; also sent as `x-request-id`. */
    requestId: string;
    /** The live login session, set by the session middleware (undefined without one). */
    session: SessionRecord | undefined;
    /** The verified API key, set by the `/v1` key check (undefined elsewhere). */
    apiKey: AuthenticatedKey | undefined;
  };
}
