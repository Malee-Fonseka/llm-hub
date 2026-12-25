import { modelName, uuid } from "@llm-hub/protocol";
import { Hono } from "hono";
import { z } from "zod";
import { usageReportService } from "../../composition.js";
import type { AppEnv } from "../../types.js";
import { atMostDays, pageQuery, period, readQuery } from "./http.js";

// `/api/usage` (API.md "Usage & logs"): numbers and ids only, there is no content to return.

export const RANGE_MAX_DAYS = 90;

// `playground`: only in rows from before version 2, which removed it.
const source = z.enum(["api", "chat", "playground", "system"]);

const summaryQuery = z
  .strictObject({
    ...period,
    groupBy: z.enum(["day", "model", "app"]),
    source: source.optional(),
    /** Minutes east of UTC, for where a day starts. The real offsets go from -12 to +14 hours. */
    utcOffset: z
      .string()
      .regex(/^-?\d{1,3}$/)
      .transform(Number)
      .pipe(z.number().min(-720).max(840))
      .default(0),
  })
  .refine(...atMostDays(RANGE_MAX_DAYS));

const requestsQuery = z
  .strictObject({
    ...period,
    ...pageQuery,
    appId: uuid.optional(),
    model: modelName.optional(),
    status: z.enum(["ok", "error", "cancelled"]).optional(),
    source: source.optional(),
  })
  .refine(...atMostDays(RANGE_MAX_DAYS));

export const usageRoutes = new Hono<AppEnv>()
  .get("/api/usage/summary", async (c) => {
    const { utcOffset, ...query } = readQuery(c, summaryQuery);
    return c.json(
      await usageReportService(c.env).summary({ ...query, utcOffsetMinutes: utcOffset }),
    );
  })
  .get("/api/usage/requests", async (c) => {
    const { limit, cursor, ...query } = readQuery(c, requestsQuery);
    return c.json(await usageReportService(c.env).requests(query, limit, cursor));
  });
