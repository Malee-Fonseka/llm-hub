import type { ConnectorFrameInput } from "@llm-hub/protocol";
import { EngineError } from "../engine/adapter.js";

export type OpResult = Extract<ConnectorFrameInput, { type: "op.result" }>["payload"];

/** For a hub that sends more than the PC takes at once. */
export const tooMany = (): OpResult => ({
  ok: false,
  code: "QUEUE_FULL",
  message: "Too many model operations at once",
});

/** The `op.result` of a failed operation. What an unexpected error says is only in the log. */
export function failedResult(error: unknown): OpResult {
  if (!(error instanceof EngineError)) {
    return { ok: false, code: "OP_FAILED", message: "connector error" };
  }
  const precise = error.code === "MODEL_NOT_FOUND" || error.code === "ENGINE_OOM";
  return {
    ok: false,
    code: precise ? error.code : "OP_FAILED",
    message: error.message.slice(0, 1000),
  };
}
