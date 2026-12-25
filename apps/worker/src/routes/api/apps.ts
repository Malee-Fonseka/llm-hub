import { epochMs, modelName, uuid } from "@llm-hub/protocol";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { appService, keyService, type CoreDeps } from "../../composition.js";
import type { AppEnv } from "../../types.js";
import { readBody, readParam, requestInfo } from "./http.js";

// `/api/apps` and `/api/keys` (API.md "Applications & keys", SECURITY §5). Only the create-key
// response carries a full key. Bodies are strict: an unknown field fails instead of being ignored.

export const RPM_DEFAULT = 20;
export const RPM_MAX = 1000;
export const QUOTA_MAX = 1_000_000_000;
export const ALLOWLIST_MAX = 50;

const name = z.string().trim().min(1).max(64);
/** An empty description is stored as none. */
const description = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .transform((text) => (text === "" ? null : text));

const notEmpty = (body: object): boolean => Object.keys(body).length > 0;

const createAppBody = z.strictObject({ name, description: description.default(null) });
const patchAppBody = z
  .strictObject({ name: name.optional(), description: description.optional() })
  .refine(notEmpty);

/** Model names and aliases; an empty list would block everything, so it is refused. */
const allowedModels = z
  .array(modelName)
  .min(1)
  .max(ALLOWLIST_MAX)
  .transform((names) => [...new Set(names)])
  .nullable();
const rpmLimit = z.number().int().min(1).max(RPM_MAX);
const monthlyTokenQuota = z.number().int().min(1).max(QUOTA_MAX).nullable();
const expiresAt = epochMs.nullable();

const createKeyBody = z.strictObject({
  name,
  allowedModels: allowedModels.default(null),
  rpmLimit: rpmLimit.default(RPM_DEFAULT),
  monthlyTokenQuota: monthlyTokenQuota.default(null),
  expiresAt: expiresAt.default(null),
});
const patchKeyBody = z
  .strictObject({
    name: name.optional(),
    allowedModels: allowedModels.optional(),
    rpmLimit: rpmLimit.optional(),
    monthlyTokenQuota: monthlyTokenQuota.optional(),
    expiresAt: expiresAt.optional(),
  })
  .refine(notEmpty);

export function appRoutes(deps: CoreDeps) {
  const apps = (c: Context<AppEnv>) => appService(c.env, deps);
  const keys = (c: Context<AppEnv>) => keyService(c.env, deps);
  const ip = (c: Context<AppEnv>) => requestInfo(c).ip;

  return new Hono<AppEnv>()
    .get("/api/apps", async (c) => {
      return c.json({ items: await apps(c).list(), nextCursor: null });
    })
    .post("/api/apps", async (c) => {
      const body = await readBody(c, createAppBody);
      return c.json(await apps(c).create(body.name, body.description, ip(c)), 201);
    })
    .get("/api/apps/:appId", async (c) => {
      return c.json(await apps(c).get(readParam(c, "appId", uuid)));
    })
    .patch("/api/apps/:appId", async (c) => {
      const id = readParam(c, "appId", uuid);
      return c.json(await apps(c).update(id, await readBody(c, patchAppBody), ip(c)));
    })
    .delete("/api/apps/:appId", async (c) => {
      await apps(c).delete(readParam(c, "appId", uuid), ip(c));
      return c.body(null, 204);
    })
    .get("/api/apps/:appId/keys", async (c) => {
      const items = await keys(c).listByApp(readParam(c, "appId", uuid));
      return c.json({ items, nextCursor: null });
    })
    .post("/api/apps/:appId/keys", async (c) => {
      const appId = readParam(c, "appId", uuid);
      return c.json(await keys(c).create(appId, await readBody(c, createKeyBody), ip(c)), 201);
    })
    .patch("/api/keys/:id", async (c) => {
      const id = readParam(c, "id", uuid);
      return c.json(await keys(c).update(id, await readBody(c, patchKeyBody), ip(c)));
    })
    .post("/api/keys/:id/revoke", async (c) => {
      return c.json(await keys(c).revoke(readParam(c, "id", uuid), ip(c)));
    });
}
