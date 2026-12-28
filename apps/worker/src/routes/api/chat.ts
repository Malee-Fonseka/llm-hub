import { modelName, uuid } from "@llm-hub/protocol";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { chatService, type CoreDeps } from "../../composition.js";
import type { RateLimiter } from "../../lib/rate-limiter.js";
import type { HubClient } from "../../services/ports.js";
import type { Settings } from "../../settings.js";
import type { AppEnv } from "../../types.js";
import { streamFromHub } from "../stream.js";
import { CHAT_BODY_MAX_CHARS, chatParams, messageText } from "./chat-fields.js";
import { pageQuery, readBody, readParam, readQuery } from "./http.js";

// `/api/conversations` (API.md "Chat and presets"). Search is a POST because Cloudflare logs
// the address of every request, and titles are the owner's text.

const TITLE_MAX = 64;

const presetId = uuid.nullable();
const createBody = z.strictObject({ model: modelName, presetId: presetId.default(null) });
const patchBody = z
  .strictObject({
    title: z.string().trim().min(1).max(TITLE_MAX).optional(),
    model: modelName.optional(),
    presetId: presetId.optional(),
    pinned: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0);
const searchBody = z.strictObject({ query: z.string().trim().min(1).max(TITLE_MAX) });
const openQuery = z.strictObject({ cursor: uuid.optional() });

const settings = { model: modelName.optional(), params: chatParams.optional() };
const regenerateBody = z.strictObject(settings);
const messageBody = z.strictObject({ ...settings, content: messageText });

export function chatRoutes(
  deps: CoreDeps & { hub: (env: Settings) => HubClient; refusals: RateLimiter },
) {
  const chats = (c: Context<AppEnv>) => chatService(c.env, deps, deps.hub(c.env), deps.refusals);
  const id = (c: Context<AppEnv>) => readParam(c, "id", uuid);

  return new Hono<AppEnv>()
    .get("/api/conversations", async (c) => {
      const { limit, cursor } = readQuery(c, z.strictObject(pageQuery));
      return c.json(await chats(c).list(limit, cursor));
    })
    .post("/api/conversations", async (c) => {
      return c.json(await chats(c).create(await readBody(c, createBody)), 201);
    })
    .post("/api/conversations/search", async (c) => {
      const { query } = await readBody(c, searchBody);
      return c.json({ items: await chats(c).search(query), nextCursor: null });
    })
    .get("/api/conversations/:id", async (c) => {
      const { cursor } = readQuery(c, openQuery);
      return c.json(await chats(c).open(id(c), cursor));
    })
    .patch("/api/conversations/:id", async (c) => {
      const changes = await readBody(c, patchBody);
      return c.json(await chats(c).update(id(c), changes));
    })
    .delete("/api/conversations/:id", async (c) => {
      await chats(c).delete(id(c));
      return c.body(null, 204);
    })
    .post("/api/conversations/:id/messages", async (c) => {
      const chat = id(c);
      const message = await readBody(c, messageBody, CHAT_BODY_MAX_CHARS);
      return streamFromHub(c, deps.hub(c.env), (call) => chats(c).send(chat, message, call));
    })
    .post("/api/conversations/:id/regenerate", async (c) => {
      const chat = id(c);
      const request = await readBody(c, regenerateBody);
      return streamFromHub(c, deps.hub(c.env), (call) => chats(c).regenerate(chat, request, call));
    })
    .post("/api/conversations/:id/edit-last", async (c) => {
      const chat = id(c);
      const message = await readBody(c, messageBody, CHAT_BODY_MAX_CHARS);
      return streamFromHub(c, deps.hub(c.env), (call) => chats(c).editLast(chat, message, call));
    });
}
