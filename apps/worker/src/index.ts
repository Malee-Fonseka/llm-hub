import { createApp } from "./app.js";
import { scheduled } from "./scheduled.js";

export { NodeHub } from "./hub/NodeHub.js";

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled,
} satisfies ExportedHandler<Env>;
