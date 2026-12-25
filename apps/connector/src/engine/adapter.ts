import type {
  InternalCode,
  inferenceRequestPayload,
  inventoryModel,
  metricsPayload,
  modelLoadPayload,
} from "@llm-hub/protocol";
import type { z } from "zod";

/** What the hub asked for (`inference.request` payload), already validated. */
export type EngineChatRequest = z.output<typeof inferenceRequestPayload>;

/** One installed model, in the `node.inventory` shape. */
export type InventoryModel = z.input<typeof inventoryModel>;

/** One model in memory, in the `node.metrics` `loaded` shape. */
export type LoadedModel = z.input<typeof metricsPayload>["loaded"][number];

/** What to load (`model.load` payload), already validated. */
export type LoadRequest = z.output<typeof modelLoadPayload>;

/** How far a download is, over all files of the model that are known so far. */
export interface PullProgress {
  readonly status: string;
  readonly completed?: number;
  readonly total?: number;
}

export interface EngineDelta {
  readonly type: "delta";
  readonly content?: string;
  readonly reasoning?: string;
}

export interface EngineDone {
  readonly type: "done";
  readonly finishReason: "stop" | "length";
  readonly usage: { readonly promptTokens: number; readonly completionTokens: number };
  readonly timings: {
    readonly loadMs?: number;
    readonly promptEvalMs?: number;
    readonly evalMs?: number;
    readonly totalMs: number;
  };
}

export type EngineChunk = EngineDelta | EngineDone;

/** A failure the hub should see as `inference.error`. Messages never contain prompt text. */
export class EngineError extends Error {
  override readonly name = "EngineError";
  constructor(
    readonly code: InternalCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

/**
 * The local inference engine (ARCHITECTURE "Portability"). `chat` yields deltas, then exactly one
 * `done`, or throws an `EngineError` (or the abort reason when `signal` fires). The listings throw
 * `EngineError` when the engine cannot answer. So do the model operations when they fail; they throw
 * the abort reason when `signal` fires.
 */
export interface EngineAdapter {
  chat(request: EngineChatRequest, signal: AbortSignal): AsyncIterable<EngineChunk>;
  /** Installed models (`node.inventory`). */
  listModels(): Promise<InventoryModel[]>;
  /** Models currently in memory (`node.metrics` `loaded`). */
  loadedModels(): Promise<LoadedModel[]>;
  /**
   * Takes every model out of memory and returns how many there were. Resolves once the memory is
   * free, throws `EngineError` when it is not.
   */
  unloadAll(): Promise<number>;
  /** Downloads a model. Continues an earlier download of it that was stopped. */
  pull(
    name: string,
    signal: AbortSignal,
    onProgress: (progress: PullProgress) => void,
  ): Promise<void>;
  /** Deletes an installed model, after taking it out of memory. */
  remove(name: string, signal: AbortSignal): Promise<void>;
  load(request: LoadRequest, signal: AbortSignal): Promise<void>;
  /** Resolves once the model's memory is free, also when it was not loaded. */
  unload(name: string, signal: AbortSignal): Promise<void>;
}
