import type { ConnectorFrameInput } from "@llm-hub/protocol";
import type { EngineAdapter } from "../engine/adapter.js";
import type { HubFrameHandler } from "../dispatcher.js";
import type { Logger } from "../log.js";
import { failedResult, tooMany } from "./result.js";

/** The hub asks again after every reconnect, so more than one at a time can happen. */
export const MAX_UNLOADS = 5;

export interface UnloadAllDeps {
  readonly engine: Pick<EngineAdapter, "unloadAll">;
  /** Stops running and waiting loads, so nothing enters the memory afterwards. */
  readonly cancelLoads: () => Promise<void>;
  /** False when the hub is gone. It asks again after the reconnect. */
  readonly send: (frame: ConnectorFrameInput) => boolean;
  /** Reports the freed memory at once instead of at the next metrics tick. */
  readonly refresh: () => void;
  readonly log: Logger;
}

/**
 * Handles `model.unload_all`, which the hub sends on pause: exactly one `op.result`, then fresh
 * inventory and metrics (CONNECTOR_PROTOCOL.md §7). It does not wait in the `OpQueue`: a pause must
 * free the memory also during a long download.
 */
export function unloadAllHandler(deps: UnloadAllDeps): HubFrameHandler<"model.unload_all"> {
  let running = 0;
  return async ({ id }) => {
    if (running >= MAX_UNLOADS) {
      deps.send({ type: "op.result", id, payload: tooMany() });
      return;
    }
    running += 1;
    try {
      await deps.cancelLoads();
      const models = await deps.engine.unloadAll();
      deps.log.info({ opId: id, models }, "unloaded all models");
      deps.send({ type: "op.result", id, payload: { ok: true } });
    } catch (error) {
      deps.log.warn(
        { opId: id, err: error instanceof Error ? error.message : String(error) },
        "could not unload all models",
      );
      deps.send({ type: "op.result", id, payload: failedResult(error) });
    } finally {
      running -= 1;
    }
    deps.refresh();
  };
}
