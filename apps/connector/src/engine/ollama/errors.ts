import { z } from "zod";
import { EngineError } from "../adapter.js";

/** Engine error messages sent to the hub are cut to this length (PROTO §6). */
export const ERROR_MESSAGE_MAX = 300;

/** The shape of Ollama's errors, as a whole answer or as one line of a stream. */
export const ollamaError = z.object({ error: z.string() });

const OOM_PATTERN = /out of memory|\boom\b|cudaMalloc|CUDA_ERROR_OUT_OF_MEMORY/i;

/** Maps an Ollama failure to an internal code (PROTO §6). */
export function classifyEngineError(status: number | undefined, message: string): EngineError {
  const text = truncate(message.trim() || "engine error", ERROR_MESSAGE_MAX);
  if (status === 404) return new EngineError("MODEL_NOT_FOUND", text, false);
  if (OOM_PATTERN.test(message)) return new EngineError("ENGINE_OOM", text, false);
  return new EngineError("ENGINE_ERROR", text, false);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The message of a failed answer. */
export async function errorText(response: Response): Promise<string> {
  const text = (await response.text()).slice(0, 4_000);
  try {
    const parsed = ollamaError.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data.error;
  } catch {
    // Not JSON: use the raw text.
  }
  return text || `HTTP ${String(response.status)}`;
}
