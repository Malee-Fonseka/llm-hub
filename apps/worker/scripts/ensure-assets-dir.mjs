// Wrangler refuses to start when the assets directory is missing. The SPA is built into
// apps/web/dist from task 0.4 on; until a build exists, create the empty directory.
import { mkdirSync } from "node:fs";

mkdirSync(new URL("../../web/dist/", import.meta.url), { recursive: true });
