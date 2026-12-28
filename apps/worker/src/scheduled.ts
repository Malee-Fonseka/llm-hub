import { systemClock } from "./adapters/clock.js";
import { cleanUp } from "./cleanup.js";

/**
 * Daily cron (wrangler.jsonc `triggers`). An error marks the run as failed in Cloudflare. The next night
 * tries again.
 */
export const scheduled: ExportedHandlerScheduledHandler<Env> = (controller, env) =>
  cleanUp(env, { clock: systemClock }, { cron: controller.cron });
