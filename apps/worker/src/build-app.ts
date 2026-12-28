import { Hono } from "hono";
import { apiKeyAuthenticator, inferenceService, sessionService } from "./composition.js";
import { RateLimiter } from "./lib/rate-limiter.js";
import { apiKeyAuth } from "./middleware/apikey-auth.js";
import { csrf } from "./middleware/csrf.js";
import { envCheck } from "./middleware/env-check.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import { httpsOnly } from "./middleware/https-only.js";
import { requestId } from "./middleware/request-id.js";
import { securityHeaders } from "./middleware/security-headers.js";
import { sessionAuth } from "./middleware/session-auth.js";
import { appRoutes } from "./routes/api/apps.js";
import { auditRoutes } from "./routes/api/audit.js";
import { authRoutes } from "./routes/api/auth.js";
import { chatRoutes } from "./routes/api/chat.js";
import { modelRoutes } from "./routes/api/models.js";
import { nodeApiRoutes } from "./routes/api/node.js";
import { presetRoutes } from "./routes/api/presets.js";
import { usageRoutes } from "./routes/api/usage.js";
import { healthRoutes } from "./routes/health.js";
import { nodeRoutes, type OpenConnector } from "./routes/node.js";
import { v1Routes } from "./routes/v1.js";
import type { Clock, Crypto, HubClient, IdGen } from "./services/ports.js";
import type { Settings } from "./settings.js";
import type { AppEnv, Visit } from "./types.js";

/** What the app gets from the place it runs in (ADR-017). */
export interface AppPlatform {
  /** Throws `InvalidEnvError` when the settings cannot be used. */
  readonly checkEnv: (env: object) => unknown;
  /** The hub for a request's settings. Tests may pass a fake. */
  readonly hub: (env: Settings) => HubClient;
  readonly openConnector: OpenConnector;
  readonly visit: (request: Request) => Visit;
}

export interface AppDeps extends AppPlatform {
  readonly ids: IdGen;
  readonly clock: Clock;
  readonly crypto: Crypto;
}

/**
 * Builds the Hono app, which is the same on every platform. Middleware order: request id (outermost, so
 * every response has one), security headers, the settings check, the facts about the visit, the HTTPS-only
 * check (D13, before any auth), CSRF (no database needed), the session check for `/api` (default `full`),
 * the API key check for `/v1`, then routes. Tests may add routes to the returned app.
 */
export function buildApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const refusals = new RateLimiter(); // lives as long as the app

  app.use(requestId(deps));
  app.use(securityHeaders());
  app.use(envCheck(deps.checkEnv));
  app.use(async (c, next) => {
    c.set("visit", deps.visit(c.req.raw));
    await next();
  });
  app.use(httpsOnly());
  app.use(csrf());
  app.use(sessionAuth((env) => sessionService(env, deps)));
  app.use(apiKeyAuth((env) => apiKeyAuthenticator(env, deps)));

  app.route("/", healthRoutes);
  app.route("/", nodeRoutes(deps.openConnector));
  app.route("/", authRoutes(deps));
  app.route("/", modelRoutes(deps));
  app.route("/", nodeApiRoutes(deps));
  app.route("/", appRoutes(deps));
  app.route("/", usageRoutes);
  app.route("/", auditRoutes);
  app.route("/", chatRoutes({ ...deps, refusals }));
  app.route("/", presetRoutes(deps));
  app.route(
    "/",
    v1Routes({
      inference: (env) => inferenceService(env, deps, deps.hub(env), refusals),
      hub: deps.hub,
    }),
  );

  app.onError(errorHandler);
  app.notFound(notFoundHandler);
  return app;
}
