import { MODEL_NAME_PATTERN } from "@llm-hub/protocol";
import { z } from "zod";
import type { Logger } from "../../log.js";
import type { InventoryModel, LoadedModel } from "../adapter.js";
import { ollamaJson } from "./http.js";

// Ollama model listing for `node.inventory` and `node.metrics` (CONNECTOR_PROTOCOL.md §7).

const tagsResponse = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      size: z.number().nonnegative(),
      digest: z.string(),
      modified_at: z.string(),
      details: z
        .object({
          family: z.string().optional(),
          parameter_size: z.string().optional(),
          quantization_level: z.string().optional(),
        })
        .optional(),
    }),
  ),
});

const showResponse = z.object({
  capabilities: z.array(z.string()).optional(),
  model_info: z.record(z.string(), z.unknown()).optional(),
});

const psResponse = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      size_vram: z.number().nonnegative().optional(),
      expires_at: z.string().optional(),
    }),
  ),
});

/** Details from `/api/show`, cached per digest. */
export interface ShowInfo {
  readonly contextLength?: number;
  readonly capabilities?: readonly string[];
}

const MAX_MODELS = 1000;
const MAX_LOADED = 100;

/** A text field trimmed to the protocol's limit; empty becomes undefined. */
function text(value: string | undefined, max: number): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** Epoch ms from an ISO date; undefined if unparsable or before 1970 (Ollama's zero time). */
export function epochMsFrom(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** Context length is under `<general.architecture>.context_length` in `model_info`. */
export function toShowInfo(show: z.infer<typeof showResponse>): ShowInfo {
  const info = show.model_info ?? {};
  const arch = info["general.architecture"];
  const ctx = typeof arch === "string" ? info[`${arch}.context_length`] : undefined;
  const capabilities = (show.capabilities ?? [])
    .map((c) => c.trim().slice(0, 64))
    .filter((c) => c !== "")
    .slice(0, 32);
  return {
    ...(typeof ctx === "number" && Number.isInteger(ctx) && ctx > 0 ? { contextLength: ctx } : {}),
    ...(capabilities.length > 0 ? { capabilities } : {}),
  };
}

export class OllamaInventory {
  private readonly showCache = new Map<string, ShowInfo>();

  constructor(
    private readonly baseUrl: string,
    private readonly log: Logger,
  ) {}

  /** `GET /api/tags`, plus `POST /api/show` for models whose digest is not cached. */
  async listModels(): Promise<InventoryModel[]> {
    const tags = await ollamaJson(this.baseUrl, "/api/tags", tagsResponse);
    const models: InventoryModel[] = [];
    const seen = new Set<string>();
    for (const tag of tags.models.slice(0, MAX_MODELS)) {
      if (!MODEL_NAME_PATTERN.test(tag.name)) {
        this.log.warn({ length: tag.name.length }, "skipping a model with an unsupported name");
        continue;
      }
      seen.add(tag.digest);
      const show = await this.show(tag.name, tag.digest);
      const family = text(tag.details?.family, 128);
      const parameterSize = text(tag.details?.parameter_size, 32);
      const quantization = text(tag.details?.quantization_level, 32);
      models.push({
        name: tag.name,
        sizeBytes: Math.round(tag.size),
        modifiedAt: epochMsFrom(tag.modified_at) ?? 0,
        ...(family === undefined ? {} : { family }),
        ...(parameterSize === undefined ? {} : { parameterSize }),
        ...(quantization === undefined ? {} : { quantization }),
        ...(show?.contextLength === undefined ? {} : { contextLength: show.contextLength }),
        ...(show?.capabilities === undefined ? {} : { capabilities: [...show.capabilities] }),
      });
    }
    for (const digest of this.showCache.keys()) {
      if (!seen.has(digest)) this.showCache.delete(digest);
    }
    return models;
  }

  /** `GET /api/ps`: models in memory, VRAM in MB, unload time in epoch ms. */
  async loadedModels(): Promise<LoadedModel[]> {
    const ps = await ollamaJson(this.baseUrl, "/api/ps", psResponse);
    return ps.models
      .filter((m) => MODEL_NAME_PATTERN.test(m.name))
      .slice(0, MAX_LOADED)
      .map((m) => {
        const expiresAt = epochMsFrom(m.expires_at);
        return {
          name: m.name,
          vramMb: Math.round((m.size_vram ?? 0) / (1024 * 1024)),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
      });
  }

  /** Cached by digest; a failed lookup is not cached and leaves the details out. */
  private async show(name: string, digest: string): Promise<ShowInfo | undefined> {
    const cached = this.showCache.get(digest);
    if (cached !== undefined) return cached;
    try {
      const info = toShowInfo(
        await ollamaJson(this.baseUrl, "/api/show", showResponse, { model: name }),
      );
      this.showCache.set(digest, info);
      return info;
    } catch (error) {
      this.log.warn(
        { model: name, err: error instanceof Error ? error.message : String(error) },
        "model details unavailable; listing it without them",
      );
      return undefined;
    }
  }
}
