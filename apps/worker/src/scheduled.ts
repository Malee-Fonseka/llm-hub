import { systemClock } from "./adapters/clock.js";
import { retentionService } from "./composition.js";
import { log } from "./log.js";

/** Daily cron (wrangler.jsonc `triggers`): deletes old records (DATA_MODEL "Retention"). */
export const scheduled: ExportedHandlerScheduledHandler<Env> = async (controller, env) => {
  const { deleted, failed, capped } = await retentionService(env, { clock: systemClock }).run();
  log(capped ? "warn" : "info", "retention.done", {
    cron: controller.cron,
    ...deleted,
    failed: failed.join(),
    capped,
  });
  // Marks the run as failed in Cloudflare. The next night tries again.
  if (failed.length > 0) throw new Error(`Retention failed for: ${failed.join(", ")}`);
};
