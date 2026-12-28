import { Hono, type Context } from "hono";
import { AppError, internalError } from "../errors.js";
import { readText } from "../lib/read-text.js";
import { invalidRequest, parseChatRequest } from "../openai/schema.js";
import type { InferenceService } from "../services/inference.js";
import type { AuthenticatedKey, HubClient } from "../services/ports.js";
import type { Settings } from "../settings.js";
import type { AppEnv } from "../types.js";
import { streamFromHub } from "./stream.js";

// The public OpenAI-compatible API (API.md §1). The API key middleware has run for every path here.

/** Below the 1 MiB frame limit of the hub protocol, so a body that is accepted always fits. */
export const V1_BODY_MAX_BYTES = 1_000_000;

const tooLarge = (): AppError =>
  new AppError({ code: "request_too_large", httpStatus: 413, message: "Body over 1 MB" });

async function readJson(request: Request): Promise<unknown> {
  const text = await readText(request, V1_BODY_MAX_BYTES);
  if (text === undefined) throw tooLarge();
  try {
    return JSON.parse(text);
  } catch {
    throw invalidRequest("The body is not valid JSON");
  }
}

function apiKey(c: Context<AppEnv>): AuthenticatedKey {
  const key = c.get("apiKey");
  // The middleware refuses requests without a key, so this would be a wiring mistake.
  if (key === undefined) throw internalError();
  return key;
}

export interface V1Deps {
  readonly inference: (env: Settings) => InferenceService;
  readonly hub: (env: Settings) => HubClient;
}

export function v1Routes(deps: V1Deps) {
  return new Hono<AppEnv>()
    .get("/v1/models", async (c) => {
      const models = await deps.inference(c.env).listModels(apiKey(c), c.get("requestId"));
      return c.json({
        object: "list",
        data: models.map((m) => ({
          id: m.id,
          object: "model",
          created: Math.floor(m.updatedAt / 1000),
          owned_by: m.kind === "alias" ? "alias" : "local",
        })),
      });
    })
    .post("/v1/chat/completions", async (c) => {
      const key = apiKey(c);
      const request = parseChatRequest(await readJson(c.req.raw));
      return streamFromHub(c, deps.hub(c.env), (call) =>
        deps.inference(c.env).chat(key, request, call),
      );
    });
}
