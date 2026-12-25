import { z } from "zod";
import {
  EngineError,
  type EngineAdapter,
  type EngineChatRequest,
  type EngineChunk,
  type EngineDone,
} from "../adapter.js";
import type { Logger } from "../../log.js";
import type { InventoryModel, LoadedModel, LoadRequest, PullProgress } from "../adapter.js";
import { LineTooLongError, readLines } from "../ndjson.js";
import { classifyEngineError, ollamaError } from "./errors.js";
import { keepAliveValue, ollamaFetch } from "./http.js";
import { OllamaInventory } from "./inventory.js";
import { deleteModel, loadModel, pullModel } from "./models.js";
import { unloadModels } from "./unload.js";

// Ollama `POST /api/chat` with `stream: true` (CONNECTOR_PROTOCOL.md §6).

const duration = z.number().nonnegative().optional();
const tokenCount = z.number().int().nonnegative().optional();

const ollamaChunk = z.object({
  message: z.object({ content: z.string().optional(), thinking: z.string().optional() }).optional(),
  done: z.boolean(),
  done_reason: z.string().optional(),
  prompt_eval_count: tokenCount,
  eval_count: tokenCount,
  total_duration: duration,
  load_duration: duration,
  prompt_eval_duration: duration,
  eval_duration: duration,
});
type OllamaChunk = z.infer<typeof ollamaChunk>;

/** The `/api/chat` request body for a hub request. Optional fields are sent only when set. */
export function toOllamaBody(request: EngineChatRequest): Record<string, unknown> {
  const o = request.options;
  const options: Record<string, unknown> = { num_predict: o.maxTokens, num_ctx: o.numCtx };
  if (o.temperature !== undefined) options.temperature = o.temperature;
  if (o.topP !== undefined) options.top_p = o.topP;
  if (o.stop !== undefined) options.stop = o.stop;
  if (o.seed !== undefined) options.seed = o.seed;
  if (o.presencePenalty !== undefined) options.presence_penalty = o.presencePenalty;
  if (o.frequencyPenalty !== undefined) options.frequency_penalty = o.frequencyPenalty;
  return {
    model: request.model,
    messages: request.messages,
    stream: true,
    options,
    keep_alive: keepAliveValue(request.keepAlive),
    ...(o.think === undefined ? {} : { think: o.think }),
  };
}

const ms = (ns: number | undefined): number | undefined =>
  ns === undefined ? undefined : Math.round(ns / 1_000_000);

function toDone(chunk: OllamaChunk): EngineDone {
  const loadMs = ms(chunk.load_duration);
  const promptEvalMs = ms(chunk.prompt_eval_duration);
  const evalMs = ms(chunk.eval_duration);
  return {
    type: "done",
    finishReason: chunk.done_reason === "length" ? "length" : "stop",
    usage: {
      promptTokens: chunk.prompt_eval_count ?? 0,
      completionTokens: chunk.eval_count ?? 0,
    },
    timings: {
      totalMs: ms(chunk.total_duration) ?? 0,
      ...(loadMs === undefined ? {} : { loadMs }),
      ...(promptEvalMs === undefined ? {} : { promptEvalMs }),
      ...(evalMs === undefined ? {} : { evalMs }),
    },
  };
}

/** Parses one stream line. A malformed line fails the request (BACKLOG D10). */
function parseLine(line: string): OllamaChunk {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    throw new EngineError("ENGINE_ERROR", "malformed engine response (not JSON)", false);
  }
  const error = ollamaError.safeParse(json);
  if (error.success) throw classifyEngineError(undefined, error.data.error);
  const chunk = ollamaChunk.safeParse(json);
  if (!chunk.success) {
    throw new EngineError("ENGINE_ERROR", "malformed engine response (unexpected shape)", false);
  }
  return chunk.data;
}

export class OllamaAdapter implements EngineAdapter {
  private readonly inventory: OllamaInventory;

  constructor(
    private readonly baseUrl: string,
    log: Logger,
  ) {
    this.inventory = new OllamaInventory(baseUrl, log);
  }

  listModels(): Promise<InventoryModel[]> {
    return this.inventory.listModels();
  }

  loadedModels(): Promise<LoadedModel[]> {
    return this.inventory.loadedModels();
  }

  unloadAll(): Promise<number> {
    return unloadModels(this.baseUrl);
  }

  pull(
    name: string,
    signal: AbortSignal,
    onProgress: (progress: PullProgress) => void,
  ): Promise<void> {
    return pullModel(this.baseUrl, name, signal, onProgress);
  }

  remove(name: string, signal: AbortSignal): Promise<void> {
    return deleteModel(this.baseUrl, name, signal);
  }

  load(request: LoadRequest, signal: AbortSignal): Promise<void> {
    return loadModel(this.baseUrl, request, signal);
  }

  async unload(name: string, signal: AbortSignal): Promise<void> {
    await unloadModels(this.baseUrl, { only: name, signal });
  }

  async *chat(request: EngineChatRequest, signal: AbortSignal): AsyncGenerator<EngineChunk> {
    const response = await ollamaFetch(this.baseUrl, "/api/chat", {
      body: toOllamaBody(request),
      signal,
    });
    if (response.body === null)
      throw new EngineError("ENGINE_ERROR", "empty engine response", false);

    try {
      for await (const line of readLines(response.body)) {
        const chunk = parseLine(line);
        if (chunk.done) {
          yield toDone(chunk);
          return;
        }
        const content = chunk.message?.content;
        const reasoning = chunk.message?.thinking;
        if (content || reasoning) {
          yield {
            type: "delta",
            ...(content ? { content } : {}),
            ...(reasoning ? { reasoning } : {}),
          };
        }
      }
    } catch (error) {
      if (error instanceof LineTooLongError) {
        throw new EngineError("ENGINE_ERROR", "malformed engine response (line too long)", false);
      }
      throw error;
    }
    throw new EngineError("ENGINE_ERROR", "engine stream ended without a final chunk", false);
  }
}
