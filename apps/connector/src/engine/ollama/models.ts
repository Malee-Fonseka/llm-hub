import { z } from "zod";
import { EngineError, type LoadRequest, type PullProgress } from "../adapter.js";
import { LineTooLongError, readLines } from "../ndjson.js";
import { classifyEngineError, ollamaError } from "./errors.js";
import { keepAliveValue, ollamaFetch } from "./http.js";
import { unloadModels } from "./unload.js";

// Changes to the installed and loaded models (CONNECTOR_PROTOCOL.md §7). Every function throws
// `EngineError` on a failure, or the abort reason when `signal` fires.

/**
 * An operation fails when Ollama says nothing for this long. A download has no limit of its own: it
 * reports all the time, and only checking a very large file is silent for a while.
 */
export const SILENCE_LIMIT_MS = 5 * 60_000;

const bytes = z.number().int().nonnegative().optional();
const pullLine = z.object({
  status: z.string(),
  digest: z.string().optional(),
  total: bytes,
  completed: bytes,
});
type PullLine = z.infer<typeof pullLine>;
const loadAnswer = z.object({ done: z.literal(true) });

/** Downloads a model, or the rest of it: Ollama keeps the parts of an earlier, stopped download. */
export async function pullModel(
  baseUrl: string,
  name: string,
  signal: AbortSignal,
  onProgress: (progress: PullProgress) => void,
  silenceMs = SILENCE_LIMIT_MS,
): Promise<void> {
  await withSilenceLimit(signal, silenceMs, async (limited, heard) => {
    const body = { model: name, stream: true };
    const response = await ollamaFetch(baseUrl, "/api/pull", { body, signal: limited });
    if (response.body === null) {
      throw new EngineError("ENGINE_ERROR", "empty engine response", false);
    }
    const sum = new LayerSum();
    try {
      for await (const line of readLines(response.body)) {
        heard();
        const entry = parsePullLine(line);
        if (entry.status === "success") return;
        onProgress(sum.add(entry));
      }
    } catch (error) {
      if (error instanceof EngineError || limited.aborted) throw error;
      if (error instanceof LineTooLongError) {
        throw new EngineError("ENGINE_ERROR", "malformed engine response (line too long)", false);
      }
      throw new EngineError("ENGINE_ERROR", "the connection to the engine was lost", true);
    }
    throw new EngineError("ENGINE_ERROR", "the download ended without a result", true);
  });
}

/** Takes the model out of memory, then deletes its files. A model in use is not deleted. */
export async function deleteModel(
  baseUrl: string,
  name: string,
  signal: AbortSignal,
  silenceMs = SILENCE_LIMIT_MS,
): Promise<void> {
  await unloadModels(baseUrl, { only: name, signal });
  await withSilenceLimit(signal, silenceMs, async (limited) => {
    const response = await ollamaFetch(baseUrl, "/api/delete", {
      method: "DELETE",
      body: { model: name },
      signal: limited,
    });
    await response.body?.cancel();
  });
}

/**
 * Loads a model. `numCtx` must be the one its requests use: Ollama loads the model again when a
 * request asks for another context length.
 */
export async function loadModel(
  baseUrl: string,
  { name, keepAlive, numCtx }: LoadRequest,
  signal: AbortSignal,
  silenceMs = SILENCE_LIMIT_MS,
): Promise<void> {
  await withSilenceLimit(signal, silenceMs, async (limited) => {
    const response = await ollamaFetch(baseUrl, "/api/generate", {
      body: {
        model: name,
        prompt: "", // loads the model without generating anything
        stream: false,
        keep_alive: keepAliveValue(keepAlive),
        ...(numCtx === undefined ? {} : { options: { num_ctx: numCtx } }),
      },
      signal: limited,
    });
    const answer = loadAnswer.safeParse(await response.json().catch(() => undefined));
    limited.throwIfAborted();
    if (!answer.success) {
      throw new EngineError("ENGINE_ERROR", "/api/generate: unexpected response shape", false);
    }
  });
}

function parsePullLine(line: string): PullLine {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    throw new EngineError("ENGINE_ERROR", "malformed engine response (not JSON)", false);
  }
  // Errors after the start of the stream come as a line: the status was already 200.
  const error = ollamaError.safeParse(json);
  if (error.success) {
    // What Ollama says about a name the registry does not know.
    const unknown = error.data.error.includes("file does not exist");
    throw classifyEngineError(unknown ? 404 : undefined, error.data.error);
  }
  const entry = pullLine.safeParse(json);
  if (!entry.success) {
    throw new EngineError("ENGINE_ERROR", "malformed engine response (unexpected shape)", false);
  }
  return entry.data;
}

/** Ollama reports each file of a model by itself. This adds them up, so progress does not restart. */
class LayerSum {
  private readonly layers = new Map<string, { completed: number; total: number }>();

  add({ status, digest, total, completed = 0 }: PullLine): PullProgress {
    if (digest !== undefined && total !== undefined) this.layers.set(digest, { completed, total });
    if (this.layers.size === 0) return { status };
    const sum = { completed: 0, total: 0 };
    for (const layer of this.layers.values()) {
      sum.completed += layer.completed;
      sum.total += layer.total;
    }
    return { status, ...sum };
  }
}

/** Runs `run` with a signal that also fires when `heard` is not called for `limitMs`. */
async function withSilenceLimit(
  signal: AbortSignal,
  limitMs: number,
  run: (limited: AbortSignal, heard: () => void) => Promise<void>,
): Promise<void> {
  const silence = new AbortController();
  const timer = setTimeout(() => {
    silence.abort();
  }, limitMs);
  try {
    await run(AbortSignal.any([signal, silence.signal]), () => {
      timer.refresh();
    });
  } catch (error) {
    if (!silence.signal.aborted || signal.aborted) throw error;
    throw new EngineError("OP_FAILED", "the engine did not answer in time", true);
  } finally {
    clearTimeout(timer);
  }
}
