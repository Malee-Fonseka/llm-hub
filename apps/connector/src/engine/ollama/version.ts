import { z } from "zod";

const versionResponse = z.object({ version: z.string().min(1).max(64) });

export type VersionResult =
  { readonly ok: true; readonly version: string } | { readonly ok: false; readonly reason: string };

/** `GET /api/version`, for the `hello` frame. Never throws. */
export async function fetchOllamaVersion(
  ollamaUrl: string,
  timeoutMs = 3_000,
): Promise<VersionResult> {
  let response: Response;
  try {
    response = await fetch(new URL("/api/version", ollamaUrl), {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "request failed" };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { ok: false, reason: `HTTP ${String(response.status)}` };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, reason: "response is not JSON" };
  }
  const parsed = versionResponse.safeParse(body);
  return parsed.success
    ? { ok: true, version: parsed.data.version }
    : { ok: false, reason: "unexpected response shape" };
}
