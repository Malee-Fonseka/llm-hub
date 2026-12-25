import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { EngineError } from "../adapter.js";
import { ollamaJson } from "./http.js";

// Frees the GPU memory Ollama holds (CONNECTOR_PROTOCOL.md §7 `model.unload`, `model.unload_all`).

const psNames = z.object({ models: z.array(z.object({ name: z.string() })) });
const generateAnswer = z.object({ done: z.boolean() });

export interface UnloadOptions {
  /** Only this model; all models when absent. */
  readonly only?: string;
  readonly signal?: AbortSignal;
  /** How long the models may take to leave the memory. */
  readonly timeoutMs?: number;
  readonly pollMs?: number;
}

/** Ollama lists `qwen3` as `qwen3:latest`, and does not care about upper and lower case. */
function canonicalName(name: string): string {
  const tagged = name.lastIndexOf(":") > name.lastIndexOf("/");
  return (tagged ? name : `${name}:latest`).toLowerCase();
}

/**
 * Unloads the models in memory and returns how many there were. Resolves only once Ollama does not
 * list them any more: it answers the unload call before the memory is free. Throws `EngineError`
 * otherwise, or the abort reason when `signal` fires.
 */
export async function unloadModels(
  baseUrl: string,
  { only, signal, timeoutMs = 15_000, pollMs = 250 }: UnloadOptions = {},
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  const asked = new Set<string>();
  let failure: EngineError | undefined;
  for (;;) {
    signal?.throwIfAborted();
    const ps = await ollamaJson(baseUrl, "/api/ps", psNames);
    const models =
      only === undefined
        ? ps.models
        : ps.models.filter(({ name }) => canonicalName(name) === canonicalName(only));
    if (models.length === 0) return asked.size;
    if (Date.now() >= deadline) {
      throw failure ?? new EngineError("OP_FAILED", "a model is still in memory", true);
    }
    for (const { name } of models) {
      if (asked.has(name)) continue;
      asked.add(name);
      try {
        // No prompt and keep_alive 0: unload now.
        const body = { model: name, prompt: "", keep_alive: 0, stream: false };
        await ollamaJson(baseUrl, "/api/generate", generateAnswer, body);
      } catch (error) {
        if (!(error instanceof EngineError)) throw error;
        failure = error; // the other models are still unloaded; `/api/ps` decides
      }
    }
    await delay(pollMs);
  }
}
