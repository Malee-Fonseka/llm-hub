import { formatSize } from "@/lib/format";
import { MODEL_NAME_PATTERN } from "@/lib/limits";
import type { ModelOp } from "@/lib/ops-api";
import type { Model } from "@/lib/serving-api";

// How the Models page talks about models and the operations on them. Pure.

export const modelDetails = (m: Model): string =>
  [
    m.family,
    m.parameterSize,
    m.quantization,
    m.sizeBytes === null ? null : formatSize(m.sizeBytes),
    // Every chat model has "completion".
    ...(m.capabilities ?? []).filter((ability) => ability !== "completion"),
  ]
    .filter((part) => part !== null)
    .join(" · ");

const WORDS = {
  pull: { running: "Downloading", succeeded: "Downloaded", failed: "download" },
  delete: { running: "Deleting", succeeded: "Deleted", failed: "delete" },
  load: { running: "Loading", succeeded: "Loaded", failed: "load" },
  unload: { running: "Unloading", succeeded: "Unloaded", failed: "unload" },
} as const;

/**
 * Sorts the server's list (newest first) for the page. The PC works on one operation at a time, in
 * order: the first of `open`; the others wait.
 */
export function sortOps(ops: readonly ModelOp[]): {
  readonly open: readonly ModelOp[];
  readonly ended: readonly ModelOp[];
} {
  return {
    open: ops.filter((op) => op.status === "running").reverse(),
    ended: ops.filter((op) => op.status !== "running"),
  };
}

/** What is happening to a model, for its row: its oldest open operation. */
export function openOpOf(ops: readonly ModelOp[], model: string): ModelOp | undefined {
  return sortOps(ops).open.find((op) => op.target === model);
}

export const runningWord = (op: ModelOp): string => WORDS[op.kind].running;

export function opTitle(op: ModelOp): string {
  const words = WORDS[op.kind];
  if (op.status !== "failed") return `${words[op.status]} ${op.target}`;
  return op.error?.code === "cancelled"
    ? `Cancelled: ${words.failed} ${op.target}`
    : `Could not ${words.failed} ${op.target}`;
}

const CONTINUES = "Download it again to continue where it stopped.";

/** Why an operation failed, and what to do about it. */
export function opReason({ kind, error }: ModelOp): string | undefined {
  if (error === undefined) return undefined;
  const pull = kind === "pull";
  switch (error.code) {
    case "cancelled":
      return pull ? CONTINUES : undefined;
    case "node_disconnected":
      return `The connection to your PC was lost.${pull ? ` ${CONTINUES}` : ""}`;
    case "model_not_found":
      return pull ? "There is no model with this name." : "Your PC no longer has this model.";
    case "engine_oom":
      return "There was not enough GPU memory. A shorter context length needs less.";
    default:
      return error.message;
  }
}

export interface OpProgress {
  /** 0 to 1; undefined while the size is not known. */
  readonly share: number | undefined;
  readonly text: string;
}

/** How far a download is. */
export function opProgress({ progress }: ModelOp): OpProgress {
  const { completed, total } = progress ?? {};
  if (completed === undefined || total === undefined || total === 0) {
    return { share: undefined, text: "Starting…" };
  }
  if (completed >= total) return { share: 1, text: "Checking the files…" };
  const share = completed / total;
  return {
    share,
    text: `${formatSize(completed)} of ${formatSize(total)} (${String(Math.floor(share * 100))}%)`,
  };
}

/** The model's name from what was typed; the library's copy button gives `ollama run <name>`. */
export const typedModelName = (text: string): string =>
  text.trim().replace(/^ollama\s+(run|pull)\s+/i, "");

export function modelNameError(name: string): string | undefined {
  if (name === "") return "Enter a name, for example qwen3:1.7b.";
  return MODEL_NAME_PATTERN.test(name)
    ? undefined
    : "Use letters, digits and the characters . _ : / - only.";
}
