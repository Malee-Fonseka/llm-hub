import { modelName, uuid } from "@llm-hub/protocol";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { presetService, type CoreDeps } from "../../composition.js";
import type { AppEnv } from "../../types.js";
import { chatParams } from "./chat-fields.js";
import { readBody, readParam } from "./http.js";

// `/api/presets` (API.md "Chat and presets").

const name = z.string().trim().min(1).max(64);
const systemPrompt = z.string().trim().min(1).max(8000).nullable();

const createBody = z.strictObject({
  name,
  model: modelName,
  systemPrompt: systemPrompt.default(null),
  params: chatParams.default({}),
});
const patchBody = z
  .strictObject({
    name: name.optional(),
    model: modelName.optional(),
    systemPrompt: systemPrompt.optional(),
    params: chatParams.optional(),
  })
  .refine((body) => Object.keys(body).length > 0);

export function presetRoutes(deps: CoreDeps) {
  const presets = (c: Context<AppEnv>) => presetService(c.env, deps);

  return new Hono<AppEnv>()
    .get("/api/presets", async (c) => {
      return c.json({ items: await presets(c).list(), nextCursor: null });
    })
    .post("/api/presets", async (c) => {
      return c.json(await presets(c).create(await readBody(c, createBody)), 201);
    })
    .patch("/api/presets/:id", async (c) => {
      const id = readParam(c, "id", uuid);
      return c.json(await presets(c).update(id, await readBody(c, patchBody)));
    })
    .delete("/api/presets/:id", async (c) => {
      await presets(c).delete(readParam(c, "id", uuid));
      return c.body(null, 204);
    });
}
