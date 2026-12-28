import { retentionService, type CoreDeps } from "./composition.js";
import { log, type LogFields } from "./log.js";
import type { Settings } from "./settings.js";

/** The daily cleanup: deletes old records (DATA_MODEL "Retention"). Throws when a table failed. */
export async function cleanUp(
  env: Settings,
  deps: Pick<CoreDeps, "clock">,
  fields: LogFields = {},
): Promise<void> {
  const { deleted, failed, capped } = await retentionService(env, deps).run();
  log(capped ? "warn" : "info", "retention.done", {
    ...fields,
    ...deleted,
    failed: failed.join(),
    capped,
  });
  if (failed.length > 0) throw new Error(`Retention failed for: ${failed.join(", ")}`);
}
