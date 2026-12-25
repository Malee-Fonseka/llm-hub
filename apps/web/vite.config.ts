import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

// The Worker (`wrangler dev`) listens on 8787. In dev, everything the SPA calls goes there, so the
// browser sees one origin, like in production (ADR-003).
const WORKER = "http://localhost:8787";
const DEV_ORIGIN = "http://localhost:5173";

// D4 (SECURITY §4): the Worker refuses a state-changing /api request unless `Origin` is its own
// origin. `changeOrigin` sends the Worker's Host, so the Worker sees its own URL
// (http://localhost:8787) rather than the dev server's. The browser sends the dev server's origin,
// so that one value, and only that one, is rewritten to the Worker's. Any other origin passes
// through unchanged and is refused, as in production; the Worker needs no allowlist.
const apiProxy: ProxyOptions = {
  target: WORKER,
  changeOrigin: true,
  configure(proxy) {
    proxy.on("proxyReq", (proxyReq) => {
      if (proxyReq.getHeader("origin") === DEV_ORIGIN) proxyReq.setHeader("origin", WORKER);
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    // Keys starting with `^` are regular expressions. They match whole path segments on purpose:
    // a plain "/node" prefix would also catch Vite's own "/node_modules/..." requests.
    proxy: {
      "^/api(/|$)": apiProxy,
      "^/v1(/|$)": WORKER,
      "^/health$": WORKER,
      "^/node/": { target: WORKER, ws: true },
    },
  },
  build: {
    // apps/web/dist is the Worker's assets directory (apps/worker/wrangler.jsonc).
    outDir: "dist",
    emptyOutDir: true,
  },
});
