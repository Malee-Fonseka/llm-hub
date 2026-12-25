import { Hono } from "hono";
import { z } from "zod";
import { auditService } from "../../composition.js";
import { AUDIT_CATEGORIES } from "../../services/audit-actions.js";
import type { AppEnv } from "../../types.js";
import { pageQuery, readQuery } from "./http.js";

// `/api/audit` (API.md "Usage & logs").

const auditQuery = z.strictObject({
  ...pageQuery,
  category: z.enum(AUDIT_CATEGORIES).optional(),
});

export const auditRoutes = new Hono<AppEnv>().get("/api/audit", async (c) => {
  const { limit, cursor, category } = readQuery(c, auditQuery);
  return c.json(await auditService(c.env).list(limit, cursor, category));
});
