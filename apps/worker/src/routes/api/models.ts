import { CONTEXT_MAX, modelName, uuid } from "@llm-hub/protocol";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { modelOpsService, modelService, type CoreDeps } from "../../composition.js";
import { withTag } from "../../services/model-ops.js";
import { ALIAS_PATTERN } from "../../services/models.js";
import type { HubClient } from "../../services/ports.js";
import type { Settings } from "../../settings.js";
import type { AppEnv } from "../../types.js";
import { readBody, readParam, requestInfo } from "./http.js";

// `/api/models`, `/api/ops` and `/api/aliases` (API.md "Models & aliases"). An operation is answered
// with 202 and its id as soon as the PC has it; `/api/ops/:opId` tells what became of it.

// Strict: a misspelled setting must fail, not look saved.
const patchBody = z
  .strictObject({
    exposed: z.boolean().optional(),
    displayName: z.string().trim().min(1).max(64).nullable().optional(),
    contextLength: z.number().int().min(512).max(CONTEXT_MAX).optional(),
    maxOutputTokens: z.number().int().min(1).max(CONTEXT_MAX).optional(),
    defaultParams: z
      .strictObject({
        temperature: z.number().min(0).max(2).optional(),
        top_p: z.number().min(0).max(1).optional(),
        seed: z.number().int().optional(),
        think: z.boolean().optional(),
      })
      .optional(),
    systemPrompt: z.string().trim().min(1).max(8000).nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0);
const pullBody = z.strictObject({ name: modelName.transform(withTag).pipe(modelName) });
const aliasBody = z.strictObject({ modelName });
const aliasName = z.string().regex(ALIAS_PATTERN);

export function modelRoutes(deps: CoreDeps & { hub: (env: Settings) => HubClient }) {
  const models = (c: Context<AppEnv>) => modelService(c.env, deps, deps.hub(c.env));
  const ops = (c: Context<AppEnv>) => modelOpsService(c.env, deps, deps.hub(c.env));

  return new Hono<AppEnv>()
    .get("/api/models", async (c) => {
      const { online, items } = await models(c).list();
      return c.json({ online, items, nextCursor: null });
    })
    .patch("/api/models/:name", async (c) => {
      const name = readParam(c, "name", modelName);
      const settings = await readBody(c, patchBody);
      return c.json(await models(c).update(name, settings, requestInfo(c).ip));
    })
    .post("/api/models/pull", async (c) => {
      const { name } = await readBody(c, pullBody);
      return c.json({ opId: await ops(c).pull(name, requestInfo(c).ip) }, 202);
    })
    .delete("/api/models/:name", async (c) => {
      const name = readParam(c, "name", modelName);
      return c.json({ opId: await ops(c).delete(name, requestInfo(c).ip) }, 202);
    })
    .post("/api/models/:name/load", async (c) => {
      return c.json({ opId: await ops(c).load(readParam(c, "name", modelName)) }, 202);
    })
    .post("/api/models/:name/unload", async (c) => {
      return c.json({ opId: await ops(c).unload(readParam(c, "name", modelName)) }, 202);
    })
    .get("/api/ops", async (c) => {
      return c.json({ items: await ops(c).list(), nextCursor: null });
    })
    .get("/api/ops/:opId", async (c) => c.json(await ops(c).get(readParam(c, "opId", uuid))))
    .post("/api/ops/:opId/cancel", async (c) => {
      const opId = readParam(c, "opId", uuid);
      await ops(c).cancel(opId);
      return c.json({ opId }, 202);
    })
    .get("/api/aliases", async (c) => {
      return c.json({ items: await models(c).listAliases(), nextCursor: null });
    })
    .put("/api/aliases/:alias", async (c) => {
      const alias = readParam(c, "alias", aliasName);
      const body = await readBody(c, aliasBody);
      return c.json(await models(c).setAlias(alias, body.modelName, requestInfo(c).ip));
    })
    .delete("/api/aliases/:alias", async (c) => {
      await models(c).deleteAlias(readParam(c, "alias", aliasName), requestInfo(c).ip);
      return c.body(null, 204);
    });
}
