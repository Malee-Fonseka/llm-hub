import type { Preset } from "@/lib/presets-api";
import type { Application, ListedKey } from "@/lib/serving-api";
import { CHAT, TWO, message, model } from "./chat-server";
import { BUCKET, NODE } from "./dashboard-data";
import { FULL, apiError, fakeApi, json, meAs, type Call } from "./fake-api";

// A fake server with something, or with nothing, on every page.

const AT = 1_797_000_000_000;
const TOTALS = { ...BUCKET, requests: 12, errors: 3, promptTokens: 700, completionTokens: 300 };
const APP: Application = {
  id: "a1",
  name: "Notes script",
  description: "Trial",
  keyCount: 2,
  activeKeyCount: 1,
  lastUsedAt: AT,
};
const KEY: ListedKey = {
  id: "k1",
  name: "laptop",
  keyId: "ABCDEFGHJKMN",
  last4: "x9Zk",
  allowedModels: null,
  rpmLimit: 60,
  monthlyTokenQuota: null,
  expiresAt: null,
  lastUsedAt: null,
  status: "active",
  monthRequests: 3,
  monthTokens: 1200,
};
const REQUEST = {
  id: "r1",
  at: AT,
  source: "api",
  appId: "a1",
  apiKeyId: null,
  requestedModel: "qwen3:1.7b",
  model: "qwen3:1.7b",
  stream: true,
  status: "ok",
  errorCode: null,
  httpStatus: 200,
  promptTokens: 1200,
  completionTokens: 34,
  queueMs: 0,
  ttftMs: 210,
  totalMs: 12_345,
  loadMs: 5,
  evalMs: 900,
  tokensPerSec: 40,
};
const AUDIT = {
  id: "u1",
  at: AT,
  action: "auth.login",
  targetType: null,
  targetId: null,
  ip: "203.0.113.7",
  userAgent: null,
  details: {},
};
const PRESET: Preset = {
  id: "p1",
  name: "Short",
  model: "chat-default",
  systemPrompt: null,
  params: {},
};

type Handlers = Parameters<typeof fakeApi>[0];

export function fullServer({
  empty = false,
  handlers = {},
}: { empty?: boolean; handlers?: Handlers } = {}) {
  const page = (...items: object[]) => json({ items: empty ? [] : items, nextCursor: null });
  return fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/node": () =>
      json(empty ? { ...NODE, online: false, metrics: null, loadedModels: [] } : NODE),
    "GET /api/usage/summary": ({ query }: Call) => {
      const key = { app: "a1", model: "qwen3:1.7b" }[query.groupBy ?? ""] ?? "2026-12-20";
      return json({
        buckets: empty ? [] : [{ ...TOTALS, key }],
        totals: empty ? BUCKET : TOTALS,
      });
    },
    "GET /api/apps": () => page(APP),
    "GET /api/apps/a1": () => json(APP),
    "GET /api/apps/a1/keys": () => page(KEY, { ...KEY, id: "k2", name: "old", status: "revoked" }),
    // One without an active key: it can be deleted.
    "GET /api/apps/a2": () => json({ ...APP, id: "a2", name: "Old script", activeKeyCount: 0 }),
    "GET /api/apps/a2/keys": () => page({ ...KEY, status: "revoked" }),
    "GET /api/models": () =>
      json({
        online: !empty,
        items: empty
          ? []
          : [
              model("qwen3:1.7b", { loaded: true, vramMb: 1628 }),
              model("gemma3:1b", { exposed: false }),
              model("old:1b", { installed: false }),
            ],
      }),
    "GET /api/aliases": () => page({ alias: "chat-default", modelName: "qwen3:1.7b" }),
    "GET /api/ops": () => page(),
    "GET /api/presets": () => page(PRESET),
    "GET /api/usage/requests": () => page(REQUEST, { ...REQUEST, id: "r2", status: "cancelled" }),
    "GET /api/audit": () => page(AUDIT),
    "GET /api/conversations": () =>
      json({ pinned: [], items: empty ? [] : [CHAT], nextCursor: null }),
    "GET /api/conversations/c1": () =>
      json({
        conversation: CHAT,
        messages: [
          ...TWO,
          message("m3", "user", "And?"),
          message("m4", "assistant", "| a |\n|---|\n| 1 |", { reasoning: "Hm" }),
        ],
        nextCursor: null,
      }),
    ...handlers,
  });
}

/** The user is known, and nothing else can be loaded. */
export const brokenServer = () => {
  const api = fullServer();
  const working = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    typeof input === "string" && input.startsWith("/api/auth/")
      ? working(input, init)
      : Promise.resolve(apiError(500, "internal"));
  return api;
};
