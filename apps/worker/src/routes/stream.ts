import type { Context } from "hono";
import type { CallContext } from "../services/inference.js";
import type { HubClient, HubStream } from "../services/ports.js";
import type { AppEnv } from "../types.js";

/** Answers with the hub's stream, and tells the hub when the client leaves before it starts. */
export async function streamFromHub(
  c: Context<AppEnv>,
  hub: HubClient,
  ask: (call: CallContext) => Promise<HubStream>,
): Promise<Response> {
  const requestId = c.get("requestId");
  const { signal } = c.req.raw;
  // Until the response starts, the hub may not notice that the client has gone (PROTO §9).
  const onAbort = () => {
    c.executionCtx.waitUntil(hub.cancel(requestId));
  };
  signal.addEventListener("abort", onAbort);
  try {
    const answer = await ask({
      requestId,
      signal,
      defer: (work) => {
        c.executionCtx.waitUntil(work);
      },
    });
    return new Response(answer.body, {
      headers: { "Content-Type": answer.contentType, "Cache-Control": "no-store" },
    });
  } finally {
    // From here on the runtime cancels the response stream, which the hub does notice.
    signal.removeEventListener("abort", onAbort);
  }
}
