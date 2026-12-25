import { Hono } from "hono";
import type { AppEnv } from "../types.js";

/** `GET /health` → `{ "status": "ok" }`. Deliberately says nothing about the node (API.md §4). */
export const healthRoutes = new Hono<AppEnv>().get("/health", (c) => c.json({ status: "ok" }));
