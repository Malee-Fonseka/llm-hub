import type { z } from "zod";
import { EngineError } from "../adapter.js";
import { classifyEngineError, errorText } from "./errors.js";

export const OLLAMA_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Ollama reads `keep_alive` as a number of seconds or a Go duration string. The string "-1" is not a
 * valid Go duration, so "-1" (keep loaded) and "0" (unload now) are sent as numbers.
 */
export function keepAliveValue(keepAlive: string): string | number {
  if (keepAlive === "-1") return -1;
  if (keepAlive === "0") return 0;
  return keepAlive;
}

/**
 * An Ollama call that may take long: the caller reads the 2xx answer. Throws `EngineError` with
 * Ollama's own message for any other answer, or the abort reason when `signal` fires.
 */
export async function ollamaFetch(
  baseUrl: string,
  path: string,
  { method = "POST", body, signal }: { method?: string; body: unknown; signal: AbortSignal },
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(new URL(path, baseUrl), {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = error instanceof Error ? error.message : "request failed";
    throw new EngineError("ENGINE_ERROR", `engine unreachable: ${reason}`, true);
  }
  if (!response.ok) throw classifyEngineError(response.status, await errorText(response));
  return response;
}

/**
 * A small Ollama JSON call: GET, or POST when `body` is given. Throws `EngineError`
 * (`ENGINE_ERROR`) for an unreachable engine, a non-2xx status or an unexpected response shape.
 */
export async function ollamaJson<T>(
  baseUrl: string,
  path: string,
  schema: z.ZodType<T>,
  body?: unknown,
  timeoutMs = OLLAMA_REQUEST_TIMEOUT_MS,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(new URL(path, baseUrl), {
      method: body === undefined ? "GET" : "POST",
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "request failed";
    throw new EngineError("ENGINE_ERROR", `engine unreachable: ${reason}`, true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new EngineError("ENGINE_ERROR", `${path}: HTTP ${String(response.status)}`, false);
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new EngineError("ENGINE_ERROR", `${path}: response is not JSON`, false);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new EngineError("ENGINE_ERROR", `${path}: unexpected response shape`, false);
  }
  return parsed.data;
}
