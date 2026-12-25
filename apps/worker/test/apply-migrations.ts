import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Every test file starts from the real migrated schema (migrations/*.sql); applying is idempotent.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
