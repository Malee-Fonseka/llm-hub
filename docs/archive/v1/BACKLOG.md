> **ARCHIVED: version 1** (phases 0–7, finished 2026-12-21). A frozen copy, kept for history. **Do not follow it
> and do not update it.** What counts now: [docs/README.md](../../README.md).

# Backlog

The ordered work list for llm-hub: every task from `ROADMAP.md`, in the same order, with the approach
taken from the other docs. ROADMAP is still the checklist (tick tasks there). This file is the "how":
use it as the starting point for each task's implementation plan (CLAUDE.md "How to work", step 2).
Nothing here replaces the plan-and-approve step.

Each task lists:

- **Needs**: tasks that must be done first.
- **Approach**: how to build it, and which doc says so.
- **Files**: main files added or changed.
- **Deps**: new dependencies, each with its one-line reason (CLAUDE.md requires this).
- **Tests**: what must be covered.
- **Docs**: docs to update in the same change.
- **Open**: decisions to settle in the task plan (also collected in §2).

Source shorthand: `ADR-nnn` = DECISIONS.md, `ARCH §n` = ARCHITECTURE.md, `PROTO §n` =
CONNECTOR_PROTOCOL.md, `SEC §n` = SECURITY.md, `DM` = DATA_MODEL.md, `API` = API.md,
`NODE §n` = LOCAL_NODE.md.

---

## 1. Order at a glance

| # | Task | Needs | Main sources |
|---|---|---|---|
| 0.1 | Monorepo scaffold | — | ADR-006, CLAUDE.md standards |
| 0.2 | CI | 0.1, GitHub repo | SEC §13 |
| 0.3 | Worker skeleton | 0.1 | ADR-003, ARCH §8, SEC §8 |
| 0.4 | Web skeleton | 0.1 | ADR-003, SEC §8 |
| 0.5 | Spike A: stream bridge + cancellation | 0.3 | ARCH §2–3, PROTO §2, §9 |
| 0.6 | Spike B: PBKDF2 CPU | 0.3, Cloudflare account | ADR-009, SEC §2 |
| 0.7 | Spike C: GPU in Docker | — (on the PC) | ADR-005, ADR-014, NODE §1–2 |
| 0.8 | First deploy | 0.3, 0.4 | ARCH §8 |
| 1.1 | `packages/protocol` | 0.1 | ADR-006, PROTO §4–5, §9 |
| 1.2 | Connector core | 1.1 | PROTO §1–3, NODE §2 |
| 1.3 | OllamaAdapter: chat | 1.2 | ADR-005, PROTO §6 |
| 1.4 | Connector metrics + inventory | 1.3 | PROTO §7–8 |
| 1.5 | NodeHub DO: connection | 1.1, 0.3 | ADR-004, ARCH §3, PROTO §1–2 |
| 1.6 | NodeHub DO: inference | 1.5 | ADR-011, ARCH §2–3, PROTO §9 |
| 1.7 | Dev route `/dev/chat` | 1.6 | ROADMAP Phase 1 |
| 1.8 | Node compose | 1.2–1.4, 0.7 | NODE §2, SEC §12 |
| 2.1 | Auth schema + migrations | 0.3 | DM Auth/Audit, ADR-007 |
| 2.2 | Crypto adapter | 0.6 | SEC §2–3, §5 |
| 2.3 | `admin:create` script | 2.1, 2.2 | SEC §2 |
| 2.4 | Auth service + routes | 2.1–2.3 | API Auth, SEC §2–3 |
| 2.5 | Session + CSRF middleware | 2.4 | SEC §3–4, API conventions |
| 2.6 | SPA auth + app shell | 2.5, 0.4 | API Auth, SEC §8 |
| 3.1 | Apps/keys/models/usage schema | 2.1 | DM |
| 3.2 | Inventory sync + minimal models API | 3.1, 1.5 | ARCH §4, DM Models |
| 3.3 | Apps + keys services/routes | 3.1, 2.2 | API Apps, SEC §5 |
| 3.4 | API key middleware | 3.3 | SEC §5 |
| 3.5 | `/v1/models`, `/v1/chat/completions` | 3.2, 3.4, 1.6 | API §1, ADR-008, ADR-013 |
| 3.6 | Usage logging | 3.5 | ARCH §2, DM Usage |
| 3.7 | SPA: apps, keys, minimal models | 3.3, 3.2, 2.6 | API, SEC §5 |
| 3.8 | Remove `/dev/chat` + `DEV_TOKEN` | 3.5 | SEC §7 |
| 3.9 | OpenAI SDK contract test | 3.5 | API §1 |
| 4.1 | Usage summary/requests | 3.6 | API Usage, DM indexes |
| 4.2 | Node routes + pause/resume | 1.6 | ARCH §3, ADR-014 |
| 4.3 | Metrics sampling | 1.5, 3.1 | ARCH §3, DM `node_metrics` |
| 4.4 | Retention cron | 3.1, 4.3 | DM Retention |
| 4.5 | SPA dashboard | 4.1–4.3 | ROADMAP 4.5 |
| 5.1 | Connector model ops | 1.4 | PROTO §7, SEC §12 |
| 5.2 | Hub ops | 5.1, 1.5 | ARCH §3–4, DM DO storage |
| 5.3 | Models API (full) | 5.2, 3.2 | API Models |
| 5.4 | SPA Models page (full) | 5.3, 3.7 | ROADMAP 5.4 |
| 6.1 | Chat schema | 3.1 | DM Chat |
| 6.2 | Context builder | — | ARCH §5 |
| 6.3 | Chat service/routes | 6.1, 6.2, 3.6 | API Chat, ARCH §5 |
| 6.4 | Presets + playground | 6.3 | API Chat |
| 6.5 | SPA chat | 6.3 | SEC §9, API chat SSE |
| 6.6 | SPA playground | 6.4, 6.5 | ROADMAP 6.6 |
| 7.1 | Security checklist + log grep | all | SEC §14 |
| 7.2 | D1 backup script | 3.1 | DM Migrations/Backups |
| 7.3 | Error pages, empty states, a11y | Phase 6 | ROADMAP 7.3 |
| 7.4 | CI deploy job | 0.2 | SEC §13 |
| 7.5 | README | all | ARCH §9 |
| 7.6 | Load test | 3.5 | ARCH §3 defaults |
| 8.x | Cloud providers (optional) | Phase 3 | ADR-010 |

Some tasks have no dependency on each other and could be done in any order inside their phase
(for example 0.7 is independent of all cloud work, and 6.2 is a pure function). The default is still
ROADMAP order.

---

## 2. Decisions to settle before or during a task

These are gaps or conflicts found while reading the docs. Per CLAUDE.md, ask the owner; settled
answers go into the docs (or an ADR) in the same change.

| # | Before task | Question | Notes |
|---|---|---|---|
| D1 | 1.2, 1.8 | **Close code 4000 + Docker restart loop.** PROTO §5 said the replaced connector exits. With `restart: unless-stopped` (NODE §2), Docker restarts it; it then replaces the newer connector, and the two keep replacing each other. | **Settled (2026-12-18):** on 4000 the connector stays running without reconnecting (close action `stay_down`) and logs an hourly reminder; restart it to reconnect. `restart: unless-stopped` stays. PROTO §3/§5 and NODE §2 updated. |
| D2 | 0.7, 1.8 | **Node host OS.** NODE §1 targets Linux, but the PC currently runs Windows 11. | **Settled (0.7):** Windows 11 + WSL2 + Docker Desktop is the node host for now; NODE §1 and §3 have the Windows notes. The Linux instructions stay for a later move. |
| D3 | 0.1 | **Node version for `.nvmrc`.** | **Settled (0.1):** Node 26, the Active LTS in Dec 2026. The connector's Docker base image uses the same major. |
| D4 | 2.5 | **CSRF `Origin` check in local dev.** In dev the SPA runs on `:5173` and proxies to `:8787`, so the browser sends `Origin: http://localhost:5173`, which is not the Worker's origin. | **Settled (2.5):** the Vite `/api` proxy uses `changeOrigin` and rewrites only `Origin: http://localhost:5173` to `http://localhost:8787`; the Worker keeps one strict rule and no allowlist. Checked through the real proxy: without the rewrite the browser's origin is refused. SECURITY §4. |
| D5 | 2.4 | **Does `totp/enroll/confirm` upgrade the session?** API says it enables TOTP and returns recovery codes, but not what happens to the session. | **Settled (2.4):** yes. The code proves possession, so confirm rotates to a new `mfa_passed=1` session (same fixation defense as `verify`). API Auth updated. |
| D6 | 3.4, 3.5 | **One D1 batch per `/v1` request** (ARCH §2: key + model + alias + usage in one batch) vs. a separate API key middleware (SEC §5 order). | **Settled (3.4), as recommended:** middleware first. Unauthenticated requests are refused before their body is read, at the cost of a second D1 round trip. ARCH §2 updated. |
| D7 | 4.2 | **Queued (not yet started) requests when the node is paused.** ARCH §3 says in-flight ones finish; the queue is not covered. | **Settled (4.2), as recommended:** queued requests fail with `NODE_PAUSED` immediately. |
| D8 | 6.3 | **Title generation vs. `waitUntil` time limit.** `waitUntil` work may be cut off about 30 s after the response ends; a cold model load can take longer. | **Settled (6.3), as recommended:** the first words of the message at once, then the hub asks for a better title. Options were: run the title request inside the chat stream before closing it, or fall back to the first few words of the user message, or (since ADR-015) let the hub queue the title request itself when the reply ends, which has no `waitUntil` limit. Failures are ignored either way (ARCH §5). |
| D9 | 6.2 | **Newest user message alone exceeds the context budget.** | **Settled (6.2), as recommended:** it is still sent with `truncated=true` and the engine cuts it, instead of returning an error. ARCH §5 updated. |
| D10 | 1.3 | **Malformed NDJSON line from Ollama.** | **Settled (2026-12-18), as recommended:** fail the request with `ENGINE_ERROR` and abort the Ollama call (also for an unexpected shape, a line over 1 MiB, or a stream without its final line). PROTO §6 updated. |
| D11 | 0.1 | **`Readme.md` vs `README.md`.** ROADMAP 7.5 says README. | **Settled (0.1):** renamed to `README.md`. |
| D12 | 1.6, 1.7, 3.5, 3.6, 6.3 | **Who encodes the client stream (ADR-015 item 2).** | **Settled (2026-12-16):** NodeHub produces the client-facing bytes and writes `request_logs`, `key_usage_monthly` and the assistant message when a request ends; the Worker passes the body through. ARCH §2, §3, §5, §6, PROTO §9 and DATA_MODEL are updated. |
| D13 | 1.2, 1.5 | **Plain `http://` is served.** On `*.workers.dev`, `http://` requests reach the Worker (checked in 0.8: `/health` 200, no redirect). Browsers use https anyway (HSTS, and `.dev` is HTTPS-only in browsers), but a script or connector set to `http://` / `ws://` by mistake would send its API key or node token unencrypted. | **Settled (2026-12-18), as recommended:** from 1.5 the Worker refuses plain `http://` on `/api`, `/v1` and `/node` with 403 `https_required` (no redirect), except on local hosts; from 1.2 the connector refuses a `ws://` `HUB_URL` except for local hosts. Written into SEC §8, API §1–§3 and NODE §2. |

Owner-only actions (Claude cannot do these; they block the listed tasks):

| Before | Action |
|---|---|
| 0.2 | ~~Create the GitHub repository and add it as `origin`.~~ Done (`origin` is set). |
| 0.2 | Make pnpm available on Node 26. Node 25+ no longer ships corepack, so the Node 26 install has no pnpm; for example run `npm install -g pnpm@12.18.0` while Node 26 is active. |
| 0.6, 0.8 | Create a Cloudflare account, run `wrangler login`, then `wrangler d1 create llm-hub` (the `database_id` goes into `wrangler.jsonc`; it is not a secret). |
| 0.7 | Install the NVIDIA driver, Docker, and the GPU container support on the PC (NODE §1). |
| 1.5, 1.7, 2.x | Set Worker secrets with `wrangler secret put` (`NODE_TOKEN`, `DEV_TOKEN`, then `API_KEY_PEPPER`, `TOTP_ENC_KEY`); keep copies in a password manager (SEC §7). |
| 2.3 | Run `pnpm admin:create --remote` and store the password. |
| 7.4 | Create a scoped `CLOUDFLARE_API_TOKEN` and set it, `CLOUDFLARE_ACCOUNT_ID` and `APP_URL` on GitHub (ARCH §8 "Set up once"). |

---

## 3. Conventions used by every task

These come from CLAUDE.md and the docs. Tasks below do not repeat them.

- **Layering (ADR-012, ARCH §6).** `routes → services → repositories/adapters`. Services import only
  ports from `services/ports.ts` (`HubClient`, `Clock`, `IdGen`, `Crypto`, repository interfaces).
  No Hono or `cloudflare:*` imports in services. `hub/` holds the DO and its pure helpers.
- **Errors.** Services throw `AppError { code, httpStatus, message, retryable }`. One error middleware
  maps it: OpenAI shape on `/v1` (API §1 table, mapping in `openai/errors.ts`), `{ error: { code,
  message, details? } }` on `/api`. No empty `catch`.
- **Validation.** zod at every boundary: env, HTTP bodies/queries, WS frames (both ways), DO bodies,
  Ollama responses, JSON columns on read and write.
- **IDs and time.** UUIDv7 via an `IdGen` port; epoch ms via a `Clock` port. Tests inject fakes.
- **Request id.** One UUIDv7 per request, sent as `x-request-id`. For inference it is also the
  `requestId` sent to the hub and the `request_logs.id` (DM).
- **Logging.** Structured JSON with `requestId`. Never log secrets or prompt/response content
  (SEC §11). Connector logs use pino with `redact`.
- **CPU (10 ms).** Stream, don't buffer. Batch D1 calls with `db.batch`. One PBKDF2 per login only.
- **DO rules.** Hibernation API only, auto-response ping/pong, no `setInterval`. `setTimeout` only for
  in-flight request timers; everything else uses the single alarm with a deadline map (ARCH §3).
- **Tests.** Services: unit tests with fake ports. Routes: integration tests through the Hono app on
  a real local D1 (`@cloudflare/vitest-plugin`). Connector: fake Ollama HTTP server + fake hub
  WS server. Timeouts are injectable so tests use small values instead of fake timers.
- **Done.** `pnpm typecheck && pnpm lint && pnpm test` green, docs updated, task ticked in ROADMAP,
  one Conventional Commit (or a few small ones).

---

## Phase 0 — Foundation and spikes

### 0.1 Monorepo scaffold
- **Needs:** D3, D11.
- **Approach:**
  - `pnpm-workspace.yaml` with `apps/*` and `packages/*`. Root `package.json` with
    `"packageManager": "pnpm@<version>"` and `engines.node`.
  - `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
    `verbatimModuleSyntax`, `isolatedModules`, `moduleResolution: "Bundler"`, ES2022+. Each package
    extends it and runs `tsc --noEmit` for typecheck.
  - `packages/protocol` exports its TypeScript source (`"exports": "./src/index.ts"`). Wrangler and
    Vite bundle it; the connector build bundles it too. No separate protocol build step.
  - ESLint flat config (`eslint.config.js`) with typescript-eslint `strictTypeChecked` and
    `stylisticTypeChecked`. `no-explicit-any` and `no-non-null-assertion` are errors; exceptions need
    `// eslint-disable-next-line <rule> -- <reason>` (`reportUnusedDisableDirectives` on).
  - Prettier with a root config and `.prettierignore`.
  - A Vitest config per package; root `pnpm test` runs `pnpm -r test`.
  - Root scripts from CLAUDE.md "Commands". Scripts for later phases run `scripts/todo.mjs`, which
    prints the task number and exits 1, so a placeholder can never look like it succeeded.
  - `.gitignore`: `node_modules`, `dist`, `.wrangler`, `.dev.vars`, `.env`, `infra/node/.env`,
    `coverage`, `backups/`. `.nvmrc` (D3). `.editorconfig`.
- **Files:** root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`,
  `.prettierrc`, `.gitignore`, `.nvmrc`, `.editorconfig`, a `package.json` + `tsconfig.json` +
  `vitest.config.ts` per package, each with one placeholder source file and test.
- **Deps (dev):** `typescript` (compiler); `eslint`, `typescript-eslint` (strict lint required by
  CLAUDE.md); `prettier` (formatting); `vitest` (test runner).
- **Tests:** a trivial test per package, so `pnpm test` exercises every workspace.
- **Docs:** CLAUDE.md "Commands" if any script name changes.
- **As built (done):**
  - Node 26 in `.nvmrc`; `engines.node` is `>=24` so Node 24 still installs. pnpm 12.18.0 pinned in
    `packageManager`.
  - `typescript` and `vitest` versions are shared through the pnpm `catalog:` in
    `pnpm-workspace.yaml`. TypeScript is **6.0.x**, not 7: typescript-eslint 8.75 supports only
    TypeScript < 6.1. Vitest was **4.1.x** (the range `@cloudflare/vitest-pool-workers` 0.23
    accepted); moved to **5.x** in 0.3 with the switch to `@cloudflare/vitest-plugin`.
  - Extra dev dep `@eslint-community/eslint-plugin-eslint-comments`: every disable comment must give
    a reason (`require-description`), which enforces the CLAUDE.md non-null-assertion rule.
  - `.gitattributes` forces LF, because Git on Windows would otherwise check files out with CRLF and
    `prettier --check` would fail.
  - `pnpm lint` = `eslint . && prettier --check .`; `pnpm format` writes. `docs/`, `CLAUDE.md` and
    `README.md` are excluded from Prettier to keep the hand-aligned tables.
  - The deploy script is `pnpm run deploy` (bare `pnpm deploy` is a pnpm built-in).
  - No install scripts needed allowing yet; revisit when wrangler/workerd or esbuild arrive (0.3,
    done: see 0.3 "As built").

### 0.2 CI
- **Needs:** 0.1; GitHub repository (owner action).
- **Approach:** `.github/workflows/ci.yml` on `push` and `pull_request`. Steps: checkout,
  `pnpm/action-setup`, `actions/setup-node` with `node-version-file: .nvmrc` and `cache: pnpm`,
  `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test`,
  `pnpm audit --prod --audit-level high` (blocks on high/critical only, SEC §13). No secrets.
- **Files:** `.github/workflows/ci.yml`.
- **Tests:** the workflow passes on the first push.
- **As built:**
  - Runs on pushes to `main`, on every pull request, and by hand (`workflow_dispatch`). Branches
    other than `main` are covered through their PR, so a PR branch is not tested twice.
  - One job, `quality`: `permissions: contents: read`, checkout with `persist-credentials: false`,
    a `concurrency` group that cancels older runs of the same ref, `timeout-minutes: 15`.
  - Actions are pinned to full commit SHAs with the version in a comment: `actions/checkout`
    v7.0.1, `pnpm/action-setup` v6.1.1, `actions/setup-node` v7.2.0. Update by hand until
    Dependabot/Renovate (optional, Phase 7).
  - pnpm comes from `packageManager` in `package.json`; Node from `.nvmrc`.
  - The audit step runs last so a new advisory never hides the typecheck/lint/test results.
  - `pnpm lint` runs Prettier over the workflow file, so a YAML syntax error fails lint locally.
  - Optional owner setting: a branch protection rule on `main` that requires the `quality` check.

### 0.3 Worker skeleton
- **Needs:** 0.1.
- **Approach:**
  - `wrangler.jsonc`: `name: "llm-hub"`, `main: "src/index.ts"`, a current `compatibility_date`,
    `observability.enabled: true` (Workers Logs, needed for Spike B CPU numbers).
    - `d1_databases`: binding `DB`, `migrations_dir: "migrations"`.
    - `durable_objects.bindings`: `NODE_HUB` → class `NodeHub`; `migrations: [{ tag: "v1",
      new_sqlite_classes: ["NodeHub"] }]`.
    - `assets`: `directory: "../web/dist"`, `binding: "ASSETS"`, `not_found_handling:
      "single-page-application"`, `run_worker_first: ["/api/*", "/v1/*", "/node/*", "/health"]`.
    - `triggers.crons: ["0 3 * * *"]` (ARCH §8).
  - `wrangler types` generates the `Env` type. `src/env.ts` validates env with zod once per isolate
    and fails closed. Secrets become required in the task that first uses them.
  - Hono app in `src/index.ts`, middleware in this order: request-id → security headers
    (SEC §8 values, plus `Cache-Control: no-store` on `/api` and `/v1`) → routes; then `app.onError`
    and `app.notFound`, which pick the `/v1` or `/api` error shape by path.
  - `AppError` and the `/api` error formatter. `GET /health` → `{ "status": "ok" }`.
  - A `scheduled` handler that only logs (filled in 4.4). An empty `NodeHub` class exported.
  - Structured JSON logger (`src/log.ts`, a thin wrapper over `console.log`).
- **Files:** `apps/worker/wrangler.jsonc`, `src/index.ts`, `src/env.ts`, `src/log.ts`,
  `src/errors.ts`, `src/middleware/{request-id,security-headers,errors}.ts`, `src/routes/health.ts`,
  `src/hub/NodeHub.ts`, `test/health.test.ts`.
- **Deps:** `hono` (API framework, ADR); `zod` (validation); `uuid` (UUIDv7, CLAUDE.md stack).
  Dev: `wrangler` (local dev, deploy, types); `@cloudflare/vitest-plugin` (Worker/DO/D1 tests).
- **Tests:** `/health` is 200 with the exact body; `x-request-id` is present; every SEC §8 header is
  present; an unknown `/api/x` returns the `/api` 404 shape; a thrown `AppError` maps correctly;
  invalid env fails closed.
- **Risk:** `wrangler dev` needs the assets directory to exist. Add a `predev` step that builds the
  web app once, or keep `apps/web/dist/.gitkeep`.
- **As built (done):**
  - **Versions:** Hono 5.0.2, zod 4.6 (now in the pnpm catalog), uuid 14, wrangler 4.173,
    `@cloudflare/vitest-plugin` 1.11 (the renamed, maintained `vitest-pool-workers`), Vitest 5.1.
    pnpm 12 holds back very new releases, so `pnpm-workspace.yaml` lists `hono@5.0.2` under
    `minimumReleaseAgeExclude`; remove that entry once Hono 5 is a few weeks old.
  - **Install scripts:** `allowBuilds` in `pnpm-workspace.yaml` allows `esbuild` and `workerd` (both
    fetch their platform binary).
  - **`wrangler.jsonc`:** as above, `compatibility_date: "2026-12-08"` (newest the installed workerd
    supports), `observability.enabled`. The D1 `database_id` is a placeholder of zeros until 0.8.
  - **Types:** `worker-configuration.d.ts` (Env + runtime types) is generated by
    `pnpm --filter @llm-hub/worker types` and committed; rerun it after every `wrangler.jsonc` change.
  - **App** (`src/app.ts`, `createApp(deps)`): middleware order request-id → security headers →
    env check → routes; `onError`/`notFound` in `middleware/errors.ts`. `src/index.ts` exports
    `{ fetch, scheduled }` and `NodeHub`.
  - **Request id:** always a new UUIDv7 (a client-sent `x-request-id` is ignored). One access log line
    per request: requestId, method, route pattern (`routePath(c, -1)`, never the raw URL or query),
    status, latency.
  - **Headers:** set after `next()` through `setResponseHeaders`, which copies a Response whose
    headers are immutable (assets/DO responses) and skips 101 WebSocket upgrades (relevant in 1.5).
  - **Env check:** `checkEnv` validates the `DB`, `NODE_HUB`, `ASSETS` bindings with zod once per
    isolate (WeakMap cache) and fails closed with 500 `internal`; the log line names fields, never
    values.
  - **Errors:** `/v1` gets `{ error: { message, type, param, code } }` with `type` from the HTTP
    status (`openai/errors.ts`); other paths get `{ error: { code, message, details? } }`. Unknown
    errors log `errorName` and a truncated message and return 500 `internal` without the message.
  - **Ports:** `services/ports.ts` has `IdGen` and `Clock`; adapters in `adapters/{id,clock}.ts`.
  - **Assets dir:** `apps/worker/scripts/ensure-assets-dir.mjs` creates `apps/web/dist` before
    `dev`, `types` and `test`.
  - **Tests** (`test/`, run in workerd; `env` comes from `cloudflare:workers`, integration calls go
    through `exports.default.fetch`): health body, UUIDv7 ids, client id ignored, every SEC §8 header
    and `no-store` on `/api`/`/v1`, 404 shapes for both API styles, AppError mapping both shapes,
    unknown error → 500 without its message, env check, access log content and no query string, the
    cron handler, the NodeHub binding (501), a D1 query.
  - **Checked by hand:** `wrangler dev` serves `/health` and the `/v1` 404 with all headers.

### 0.4 Web skeleton
- **Needs:** 0.1.
- **Approach:**
  - Vite + React + TypeScript. Tailwind through `@tailwindcss/vite`. Run `shadcn` init (components are
    copied into `src/components/ui`). React Router with `createBrowserRouter`. A
    `QueryClientProvider` at the root. One placeholder page.
  - `public/_headers` with the CSP and headers from SEC §8. Vite copies it to `dist`, where Workers
    Static Assets applies it.
  - Vite dev proxy: `/api`, `/v1`, `/health` → `http://localhost:8787`; `/node` with `ws: true`.
    (The `Origin` rewrite for D4 is added in 2.5.)
  - No external fonts, scripts or analytics: system font stack only (SEC §8).
  - Root `pnpm dev` runs the worker and web `dev` scripts in parallel
    (`pnpm --parallel --filter worker --filter web dev`), so no extra dependency is needed.
- **Files:** `apps/web/{index.html,vite.config.ts,src/main.tsx,src/App.tsx,src/routes/*,public/_headers}`,
  `components.json`, `src/index.css`.
- **Deps:** `react`, `react-dom`, `react-router` (stack); `@tanstack/react-query` (server state);
  `tailwindcss`, `@tailwindcss/vite` (styling); shadcn's runtime deps `class-variance-authority`,
  `clsx`, `tailwind-merge`, `lucide-react` (required by copied components). Dev: `vite`,
  `@vitejs/plugin-react`; `@testing-library/react`, `jsdom` (component tests).
- **Tests:** the placeholder page renders; a test checks that `public/_headers` contains the SEC §8
  CSP string (to catch drift).
- **As built (done):**
  - **Versions:** React 19.3, React Router 8.5 (data mode: `createBrowserRouter` + `RouterProvider`,
    same API as v7), TanStack Query 5, Vite 8.4, `@vitejs/plugin-react` 6, Tailwind 4.3 via
    `@tailwindcss/vite`, jsdom 31.2. pnpm's release-age policy is respected: no new exceptions (the
    range `^31.0.0` lets pnpm pick a settled jsdom instead of the one released a day earlier).
  - **shadcn:** `shadcn init -t vite -b radix` (style `new-york`, base color `neutral`, CSS
    variables) plus `button` and `card`. Current shadcn uses its own package **`cn`** (by shadcn,
    replaces `clsx` + `tailwind-merge`, which were therefore not kept) and **`radix-ui`**; the
    `shadcn` package is a dev dependency because `index.css` imports `shadcn/tailwind.css`.
    Generated components passed strict lint after Prettier, unchanged.
  - **TypeScript:** solution-style `tsconfig.json` referencing `tsconfig.app.json` (DOM, JSX,
    `vite/client`, `@/*` alias) and `tsconfig.node.json` (Vite/Vitest configs and the `_headers`
    test, Node types). typescript-eslint's project service resolves both.
  - **Pages:** `src/router.tsx` holds the route table (root layout, home, `*` → 404 page), shared
    by `main.tsx` and the tests. The home page shows **API status** from `GET /health` via
    TanStack Query (`src/lib/api.ts`, response checked with zod).
  - **Dev proxy:** regex keys `^/api(/|$)`, `^/v1(/|$)`, `^/health$`, `^/node/` (WebSocket) to
    `localhost:8787`. A plain `/node` prefix also matched Vite's own `/node_modules/...` requests
    and broke the page; whole-segment matching avoids that. A bare `/api` request (no path after it)
    was still answered by Vite in a manual check; real endpoints all have a path, so this is left as
    is. The Origin rewrite for D4 is still task 2.5.
  - **`public/_headers`:** the exact SEC §8 headers for `/*`; Vite copies it into `dist`.
  - **ESLint:** `eslint-plugin-react-hooks` (`recommended-latest`) on `apps/web/**/*.{ts,tsx}`.
  - **Root:** `pnpm dev` runs the Worker and Vite in parallel. `pnpm build` stays a placeholder until
    0.8; `pnpm --filter @llm-hub/web build` already builds `apps/web/dist` (about 142 KB gzipped JS).
  - **Tests:** home page states ok / checking… / unreachable (network error, 500, bad body); unknown
    path → 404 page inside the layout; `_headers` has exactly the SEC §8 headers (runs in the Node
    environment because it reads the file).
  - **Checked by hand:** `pnpm dev`, then in the browser `http://localhost:5173` shows "API status:
    ok" with no console errors, and `/no/such/page` shows the 404 page; `/health`, `/api/x`,
    `/v1/x` through `:5173` return the Worker's responses with `x-request-id`.

### 0.5 Spike A — stream bridge + cancellation
- **Needs:** 0.3. Run on the branch `spike/stream-bridge`. Throwaway code that is never merged.
- **Approach:**
  - Worker route → DO `/enqueue` → DO sends frames to a test WS client (Node script, `ws`) → the client
    streams 200 fake deltas, 20 ms apart → the DO writes NDJSON → the Worker re-emits it as SSE.
  - Check the three points from ROADMAP 0.5 with `curl -N`. Run locally with `wrangler dev` first,
    then deployed.
  - Also record:
    - Does cancelling the Worker's read of the DO response reach the DO stream's `cancel()`?
    - Time from Ctrl-C to `inference.cancel` arriving at the client.
    - Worker CPU time per streamed request in Workers Logs (checks the 10 ms budget for SSE encoding).
    - Hibernation evidence: the DO constructor logs again after idle, while
      `getWebSocketAutoResponseTimestamp` keeps advancing.
- **Output:** add a new ADR (ADR-015, "Stream bridge spike findings") with numbers and any design
  changes. Update ARCH §2–3 if the cancellation chain differs.
- **As built (done):**
  - Ran in a git worktree (branch `spike/stream-bridge`, never merged). Separate entry (`src/spike/`) and config (`wrangler.spike.jsonc`, Worker
    `llm-hub-spike`, no D1), so the real skeleton was not touched. Fake connector and measuring
    client: `apps/worker/spike/spike.mjs` (`ws`). Raw numbers: `apps/worker/spike/RESULTS.md` there.
  - All three ROADMAP checks pass, locally and deployed (Free plan). Cancel reaches the connector in
    80/80 trials, deployed p50 209–231 ms, max 315 ms, always through the designed `cancel()` chain.
    The DO hibernates between reads with the socket attached.
  - New finding: SSE encoding in the Worker costs 47–99 ms CPU per 200 deltas; passing the DO body
    through costs 0–1 ms. Design change in ADR-015 item 2, accepted as **D12**.
  - `wrangler tail` drops most DO events; DO behavior was proven with counters in DO SQLite.
  - The spike Worker `llm-hub-spike` was deleted afterwards.

### 0.6 Spike B — password hashing CPU
- **Needs:** 0.3; Cloudflare account and `wrangler login` (owner action). Deploys a temporary Worker.
- **Approach:** a temporary route (unguessable path, removed afterwards) runs WebCrypto
  `deriveBits` PBKDF2-SHA256 at 10k/25k/50k/100k iterations. Call each setting about 10 times and read
  `cpuTime` from Workers Logs. Choose the highest count that keeps the whole login request at about
  7 ms CPU or less (SEC §2).
- **Output:** an "ADR-009 addendum" with the measurements and the chosen count, as ROADMAP asks.
  Remove the route and redeploy.
- **As built (done):**
  - Separate throwaway Worker `llm-hub-spike-b` (own worktree, branch `spike/pbkdf2`, never merged; raw numbers in `apps/worker/spike-b/RESULTS.md` there) instead of a
    route in the real Worker, so "remove the route" means deleting that Worker. All routes require a
    bearer token. Routes: `/noop` (baseline, 0 ms), `/hash?iter=N`, `/login-sim?iter=N` (the CPU
    parts of a login, without D1).
  - Added 15k and 20k to the four planned counts, because the rule asks for the highest count that
    fits and 25k did not. **Chosen: 15,000** (login p50 5 ms, max 6 ms). Recorded as the ADR-009
    addendum and in SEC §2; 2.2 and 2.3 above now name the constant.
  - Deployed runtime refuses > 100,000 iterations; local `wrangler dev` does not → 2.2 must check.
  - `wrangler tail` again dropped about half the events; 7 bench runs gave 13–35 samples per setting.
  - `llm-hub-spike-b` was deleted afterwards (this is the "remove the route" step).

### 0.7 Spike C — GPU in Docker
- **Needs:** a PC with the GPU; D2 for host notes.
- **Approach (on the PC):**
  - `docker run --rm --gpus all nvidia/cuda:<tag>-base nvidia-smi`.
  - Run `ollama/ollama:<pinned tag>` with a GPU reservation and a named volume.
  - `ollama pull qwen3:1.7b`, run one prompt, and check that `ollama ps` shows `100% GPU`.
  - Check that a container with `capabilities: [gpu, utility]` can run `nvidia-smi`.
- **Output:** the pinned Ollama tag, driver and CUDA versions, and any Windows/WSL2 notes go into
  NODE §1–2.
- **As built (done, 2026-12-16):**
  - Both ROADMAP checks pass on Windows 11 + Docker Desktop. `ollama/ollama:0.40.22` with the NODE §2
    settings: `ollama ps` shows `100% GPU` for `qwen3:1.7b` (29/29 layers, 1,745 MiB of VRAM,
    113–122 tokens/s). Numbers are in NODE §4.
  - `nvidia-smi` works with `[gpu, utility]`, and also under the connector's hardening (uid 1000,
    `read_only`, `cap_drop: [ALL]`, `no-new-privileges`). It reports utilization, VRAM, temperature and
    power. Tested in the CUDA (Ubuntu) image, not yet in the connector's `node:<lts>-slim` image.
  - Keep-alive: the idle model unloaded by itself after about 5 minutes and VRAM went back to 0 MiB.
  - First token after a load is about 3.2 s, but the very first load took over 70 s. That fits ARCH
    §3's 120 s first-token timeout, with less margin for bigger models. Not tested after a reboot.
  - The connector must parse decimals: `nvidia-smi` printed `temperature.gpu` as `42.60` in the
    containers (task 1.4).
  - Kept for 1.8: the Ollama image and the volume `llm-hub-ollama` (with `qwen3:1.7b`). The test
    containers were removed.

### 0.8 First deploy
- **Needs:** 0.3, 0.4; Cloudflare account and D1 database (owner action).
- **Approach:** `pnpm run deploy` (bare `pnpm deploy` is a pnpm built-in) = `pnpm build` (web → `apps/web/dist`, typecheck worker) then
  `wrangler deploy` from `apps/worker`. Verify on `*.workers.dev`: the SPA placeholder loads; a deep
  link (`/some/route`) returns the SPA; `/health` responds; the SEC §8 headers are on both.
- **Docs:** ARCH §8 with the real Worker URL pattern if it changes.
- **As built (done, 2026-12-16):**
  - `pnpm build` = web (typecheck + Vite) then Worker (`wrangler deploy --dry-run --outdir dist`, no
    login needed). `pnpm run deploy` = `pnpm build`, then `wrangler deploy`. The connector joins
    `pnpm build` in 1.8; `packages/protocol` has no build step.
  - CI also runs `pnpm build`, and now runs on pushes to `dev` as well as `main`.
  - D1 database `llm-hub` (empty until 2.1); its id is in `wrangler.jsonc`.
    `workers_dev: true` and `preview_urls: false` are explicit.
  - Checked on the deployed Worker: `/` shows "API status: ok"; `/some/route` loads the SPA's 404 page; `/health` 200;
    `/api/nope`, `/v1/nope` and `/node/connect` return JSON 404s; the SEC §8 headers are on pages, assets
    and API responses; no source map or `_headers` file is served.
  - A new `workers.dev` address answers with Cloudflare's own 404 page for about 30 s after the first
    deploy.
  - Plain `http://` is served without a redirect: recorded as **D13**, settled 2026-12-18.

**Phase 0 exit:** CI green, three spikes written up in DECISIONS, skeleton deployed.

---

## Phase 1 — Node link and inference path

### 1.1 `packages/protocol`
- **Needs:** 0.1.
- **Approach:**
  - Two-step frame parsing (PROTO §4):
    1. Parse the envelope (`v: 1`, `type: string`, `id?`, `ts`, `payload: unknown`).
    2. Look up the payload schema for `type` in a registry.
  - Results: an unknown type → `{ kind: "unknown" }` (log and ignore); a known type with a bad
    payload → `{ kind: "invalid", issues }` (the receiver closes with 4400).
  - Literal `ping`/`pong` are handled before JSON parsing.
  - Typed `encodeFrame(type, id, payload)` builders. A size check against the 1 MiB limit
    (`FRAME_MAX_BYTES`).
  - Schemas for every frame in PROTO §5 (both directions), `InternalCode`, close codes (as a const
    object with each code's meaning and connector action), `HubEvent`, the `/enqueue` body (with
    `output` and `record`, PROTO §9), the hub
    rejection body `{ code, message, retryAfterSec?, logged }`, the `/state` response, the `/ops` body, the
    op record, and the model-name regex `^[a-zA-Z0-9._:/-]{1,128}$` (SEC §12).
- **Files:** `packages/protocol/src/{envelope,frames.connector,frames.hub,hub-events,codes,internal-api,limits,index}.ts`.
- **Deps:** `zod` (schemas are the contract, ADR-006).
- **Tests:** a valid sample per frame type parses; invalid samples fail with a useful `path`;
  unknown type; oversize frame; encode → parse round trip; `HubEvent` stream samples.
- **Docs:** PROTO intro notes that the package is now the source of truth.
- **As built:**
  - Files as listed. The direction-specific parse and encode functions live with their registry
    (`parseConnectorFrame` / `encodeConnectorFrame` in `frames.connector.ts`, `parseHubFrame` /
    `encodeHubFrame` in `frames.hub.ts`); `envelope.ts` holds the generic two-step parser.
  - `parse*` never throws and returns `ping`, `pong`, `too_large`, `invalid` (issues: path +
    message, never the received value), `unknown` or `frame` (typed union by `type`). Encoders throw
    `FrameEncodeError` (`invalid` or `too_large`) and strip unknown payload keys.
  - Decisions taken with the plan's approval: epoch-ms timestamps; UUID ids, required exactly on
    `inference.*`, `op.*`, `model.*`; unknown payload keys dropped; non-empty delta; API §1 option
    ranges; op record status `running|ok|failed`; every `node.metrics` GPU field optional (PROTO §8);
    close 4000 encoded as `exit` pending D1 (changed to `stay_down` in 1.2). The test-only timer override in `/enqueue` comes in 1.6.
  - Also: `closeAction(code)` (unknown codes such as 1006 → reconnect), `pauseResponse`,
    `opsAccepted`. Types are looked up with `Object.hasOwn`, so `toString` / `__proto__` are unknown.
  - 75 tests (`frames.test.ts`, `internal-api.test.ts`).

### 1.2 Connector core
- **Needs:** 1.1; D1 (settled); D13 (settled).
- **Approach:**
  - `config.ts`: zod over env (NODE §2 table). Exit with a readable message if invalid. `HUB_URL`
    must be `wss://`; `ws://` is accepted only for local hosts (`localhost`, `127.0.0.1`, `[::1]`,
    `host.docker.internal`), per D13.
  - `log.ts`: pino with `redact` for `NODE_TOKEN` and the auth header.
  - `hub/client.ts`: a `ws` client with `Authorization: Bearer` and `X-Protocol-Version: 1` headers.
    It sends `hello` on open and waits for `hello.ack`, whose config sets the metrics interval.
  - `hub/backoff.ts`: pure function. Full jitter, base 1 s, ×2, cap 60 s, reset after 60 s stable.
    Random source is injectable.
  - `hub/heartbeat.ts`: sends `ping` every 20 s; closes and reconnects if no `pong` within 45 s.
  - `hub/close-policy.ts`: pure map from close code to `reconnect | exit(code)` (PROTO §5 table + D1).
  - `dispatcher.ts`: parses each incoming frame and routes it to a handler registry (filled by
    1.3–1.4, 5.1). A bad payload from the hub → close 4400.
  - Outgoing frames are size-checked before sending.
  - `main.ts`: on SIGTERM/SIGINT, abort all in-flight work, close with 1000, exit 0.
- **Deps:** `ws` (Node WS client with custom headers, PROTO §1); `pino` (structured logs, stack);
  `zod`. Dev: `tsx` (dev runner for `pnpm dev:connector`); `esbuild` (bundle the connector and
  protocol into one file for Docker); `@types/ws`.
- **Tests (fake hub = `WebSocketServer` on a random port):** config rejects `ws://` to a remote
  host and accepts it for each local host; headers sent; `hello` is the first frame;
  reconnect after server close with backoff (injected clock/random); exit on 4401/4426; behavior on
  4000 per D1; the pong watchdog triggers a reconnect; an invalid hub frame closes with 4400;
  SIGTERM handling (call the shutdown function directly).
- **As built:**
  - `config.ts`, `log.ts`, `hub/{backoff,heartbeat,client}.ts`, `dispatcher.ts`,
    `engine/ollama/version.ts`, `connector.ts` (`startConnector`, testable without a process) and a
    thin `main.ts` (signals, exit code). No `close-policy.ts`: close actions come from the protocol
    package (`closeAction`, now with `stay_down` for 4000 per D1) plus `sessionAction`, which also
    maps HTTP answers to the upgrade: 401 / 403 → exit, anything else → retry.
  - `hello` carries the Ollama version from `GET /api/version` (3 s timeout), or `"unknown"` with a
    warning; GPU details join in 1.4. No `hello.ack` within 15 s → close and reconnect.
  - Frames are sent only after `hello.ack` (`client.send` returns false otherwise). Disconnect hooks
    (`dispatcher.onDisconnect`) run on every close, including shutdown; 1.3 registers its abort there.
  - Staying down keeps the process alive with an hourly reminder, so Docker does not restart it.
  - `METRICS_INTERVAL_MS` removed from NODE §2 (the hub sets it in `hello.ack`).
  - `pnpm dev:connector` runs `tsx watch --env-file-if-exists=.env`; `apps/connector/.env.example`
    added. `pnpm build` now also bundles the connector to `apps/connector/dist/main.cjs` (esbuild,
    CJS, `bufferutil`/`utf-8-validate` external); the bundle was run and logs and backs off as
    expected.
  - Deps: `ws`, `pino`, `zod`, `@llm-hub/protocol`; dev `tsx`, `esbuild`, `@types/ws`,
    `@types/node` (26, the version already in the lockfile; a second version broke Worker linting).
  - 55 tests: units (config, backoff, heartbeat with fake timers, session actions, dispatcher) and
    integration against a fake hub and fake Ollama. Signals themselves are not tested (Windows
    cannot deliver SIGTERM to a child process); `shutdown()` is.

### 1.3 OllamaAdapter — chat
- **Needs:** 1.2; D10 (settled).
- **Approach:**
  - `engine/adapter.ts`: `EngineAdapter` interface (`chat(req, signal): AsyncIterable<EngineChunk>`;
    op methods added in 1.4/5.1).
  - `engine/ollama/chat.ts`: `POST /api/chat` with `stream: true`. Options map: `temperature`,
    `top_p`, `num_predict` ← `maxTokens`, `stop`, `seed`, `presence_penalty`, `frequency_penalty`,
    `num_ctx`, plus `think` and `keep_alive`. Uses Node's built-in `fetch` with an `AbortController`.
  - `engine/ndjson.ts`: splits lines across chunk boundaries (buffer + `TextDecoder` in streaming
    mode); each line is parsed with a zod schema of the Ollama chunk.
  - Final chunk: convert ns → ms; `done_reason` → `finishReason`.
  - Errors (PROTO §6): 404 → `MODEL_NOT_FOUND`; "out of memory"/CUDA OOM → `ENGINE_OOM`; otherwise
    `ENGINE_ERROR`, message cut to 300 chars.
  - `inference/runner.ts`: handles `inference.request` with an in-flight map
    `requestId → AbortController` (a duplicate id is rejected).
  - `inference/coalescer.ts`: pure, injectable clock. Merges deltas for up to 50 ms.
  - On `inference.cancel`: abort, then send `inference.done { finishReason: "cancelled" }` with the
    counts known so far (zeros if none).
- **Deps:** none new (built-in `fetch`).
- **Tests (fake Ollama = `node:http` server streaming NDJSON with controlled splits):** content and
  reasoning deltas; a line split across chunks; timings converted; `length` finish; 404/OOM/other
  errors; malformed line (D10); cancel mid-stream stops the server response and sends a cancelled
  `done`; coalescing groups fast deltas and flushes on done.
- **As built:**
  - `engine/{adapter,ndjson}.ts`, `engine/ollama/chat.ts`, `inference/{coalescer,runner}.ts`, wired in
    `connector.ts` (dispatcher handlers for `inference.request` / `inference.cancel`, a disconnect
    hook that aborts all). `ConnectorDeps.engine` lets tests replace the adapter.
  - Duplicate ids are logged and ignored (an error under that id would end the original request at
    the hub). A cancel sends `done { finishReason: "cancelled" }` with zero counts and the elapsed
    time; buffered deltas are discarded and nothing is sent after the terminal frame.
  - `keep_alive` `-1` / `0` are sent as numbers (Ollama rejects the string `"-1"`).
  - Checked against the real `ollama/ollama:0.40.22` with `qwen3:1.7b` (temporary container,
    localhost only, removed afterwards): stream shape and ms timings as parsed; `think: false` gives
    clean content; `think: true` **and `think` unset** both put reasoning in `thinking` (no `<think>`
    tags), and the thinking tokens use up `num_predict` (200 tokens of thinking, empty content,
    `length`); 404 → `MODEL_NOT_FOUND`; string `"-1"` keep-alive → HTTP 400; a cancel after 5
    deltas made Ollama log `cancel task` and end the request at once. A cold first load took 92 s
    (load 45 s + first prompt 32 s), after that ~115 tok/s as in 0.7.
  - 87 connector tests (32 new: NDJSON reader, request mapping, adapter against a fake Ollama, runner
    with a scripted engine, coalescer with fake timers, end to end through the fake hub).

### 1.4 Connector metrics + inventory
- **Needs:** 1.3.
- **Approach:**
  - `metrics/nvidia-smi.ts`: `execFile` (no shell) with the fixed PROTO §8 query and a 5 s timeout.
    Parse the CSV; `[N/A]` fields are omitted; ENOENT → `gpu` absent.
  - `engine/ollama/inventory.ts`: `GET /api/tags`, then `POST /api/show` per model, cached by
    `digest`. Map to the `node.inventory` model shape (family, parameter size, quantization,
    `<arch>.context_length`, capabilities).
  - `engine/ollama/ps.ts`: `GET /api/ps`; `size_vram` → MB, plus `expires_at`.
  - Scheduling: inventory once after `hello.ack`; metrics every `metricsIntervalMs` from
    `hello.ack` (one timer, cleared on disconnect); `node.refresh` sends both now.
- **Tests:** nvidia-smi parser fixtures (normal, `[N/A]` fields, missing binary); inventory mapping
  against recorded `/api/show` fixtures; the digest cache avoids a second `/api/show`; metrics timer
  starts after `hello.ack` and stops on close.
- **As built:**
  - `metrics/nvidia-smi.ts` (`parseNvidiaSmi`, `GpuProbe`), `engine/ollama/inventory.ts`
    (`/api/tags` + `/api/show` and `/api/ps` together, so no separate `ps.ts`),
    `engine/ollama/http.ts` (small JSON call with a 10 s timeout), `metrics/reporter.ts`
    (`NodeReporter`), `FailureLog` in `log.ts` (warn once when a failure starts, info when it
    clears). `EngineAdapter` gained `listModels()` and `loadedModels()`.
  - Additions to the plan: first metrics straight after `hello.ack`; the inventory is retried on each
    tick until Ollama answers; `/api/show` failures list the model without details; bad names are
    skipped; results that arrive after a disconnect are dropped. PROTO §7–§8 updated.
  - Checked on this PC: real `nvidia-smi` parses (with the model loaded: 100 % util, 1,745 MiB);
    against `ollama/ollama:0.40.22` (temporary container, localhost only, removed afterwards)
    `qwen3:1.7b` maps to context 40,960, capabilities completion/tools/thinking, 1,628 MB VRAM in
    `/api/ps`; both frames pass the protocol schemas; `keep_alive -1` gives `expires_at` in 2319.
  - 116 connector tests (30 new, one removed: the "dispatches hello.ack" placeholder, since the
    reporter now owns that handler and the reporting tests cover it). The fake hub's `nextOf` keeps
    frames it skips, because inventory and metrics can arrive in either order.

### 1.5 NodeHub DO — connection
- **Needs:** 1.1, 0.3; `NODE_TOKEN` secret; D13 (settled).
- **Approach:**
  - **`middleware/https-only.ts` (D13):** on `/api/*`, `/v1/*` and `/node/*`, a request whose URL
    is `http:` gets 403 `https_required`, in the path's error format (OpenAI shape on `/v1`), with no
    redirect, before any auth runs. Local hosts (`localhost`, `127.0.0.1`, `[::1]`) are allowed so
    `wrangler dev` works. First check on the deployed Worker that `http://` really shows up as
    `http:` in `request.url`; if it does not, use the `CF-Visitor` header instead.
  - **Worker `routes/node.ts`:** no `Upgrade: websocket` header → 426. Token check: hash both sides
    with SHA-256 and compare with `timingSafeEqual` (SEC §6); bad token → 401. Forward the request to
    the DO stub (`idFromName("primary")`). After a 101, write the `node.connected` audit event with
    `waitUntil`. (Until the audit table exists in 2.1, this is a log line, switched over in 2.1.)
  - **DO `fetch /connect`:**
    - A wrong `X-Protocol-Version` → accept, then close with 4426. Close codes need an open socket,
      so this differs from API's HTTP 426; note it in API §3.
    - Close any existing `"connector"` socket with 4000 `replaced`.
    - `ctx.acceptWebSocket(server, ["connector"])`.
    - `serializeAttachment({ connectedAt, helloAt: null })` so the state survives hibernation.
    - Add a `helloDeadline` (10 s) to the alarm deadline map.
  - **Constructor:** `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))`.
  - **`webSocketMessage`:** parse with the protocol package.
    - `hello` → store `nodeInfo` (+ `connectedAt`, `protocolVersion`), send `hello.ack`
      (`metricsIntervalMs`, `maxConcurrency`), clear the deadline.
    - `node.inventory` / `node.metrics` → DO storage (`metrics` with `receivedAt`).
    - Invalid payload → close 4400. Frames larger than 1 MiB → close 4413.
  - **`webSocketClose` / `webSocketError`:** fail in-flight work (hook used in 1.6); write the
    `node.disconnected` audit event to D1 (the DO's only D1 writes are audit and metrics, ARCH §6).
  - **`alarm()`:** process due deadlines (`hello` timeout → close 4408), then set the alarm to the
    earliest remaining deadline. `hub/deadlines.ts` is pure and unit-tested.
  - **`hub/presence.ts`** (pure): `online = socket exists && (lastAutoResponse ?? connectedAt)` is
    under 60 s old. Use `connectedAt` before the first ping, to avoid "offline" right after connect.
  - `GET /state` returns the PROTO §9 shape.
- **Tests (`@cloudflare/vitest-plugin`; the test acts as connector via `fetch` with `Upgrade` →
  `response.webSocket.accept()`):** `http://` on `/api`, `/v1`, `/node` → 403 `https_required` in
  each format, local hosts allowed, pages and `/health` unaffected; 401 on a bad token; 426 without upgrade; 4426 on a wrong version;
  `hello` → `hello.ack`; a second connector replaces the first (4000); `hello` timeout fires via
  `runDurableObjectAlarm` (4408); invalid frame → 4400; `/state` before and after `hello`; presence
  function table.
- **Risk:** miniflare's auto-response and hibernation emulation may differ from production; use
  Spike A results for those parts.
- **As built:**
  - `middleware/https-only.ts`, `routes/node.ts`, `adapters/{token,hub}.ts`, `hub/{NodeHub,config,
    deadlines,presence}.ts`; `NODE_TOKEN` in the env schema; `@llm-hub/protocol` as a workspace
    dependency of the Worker; `apps/worker/.dev.vars.example` (with a `.gitignore` exception).
  - Choices approved with the plan: plain http is detected from the URL scheme **or** `CF-Visitor`,
    so no deploy was needed first (confirm after the next deploy with
    `curl -i http://<worker>/api/x` → 403); `host.docker.internal` is a local host too; online
    requires `hello`; a frame before `hello`, a second `hello` or a binary frame → 4400.
  - The `Authorization` header is stripped before the hub. Audit events are log lines until 2.1
    (`node.connected` in the Worker; `node.replaced` / `node.disconnected` in the DO).
  - Deadlines are a stored name → time map served by the one alarm; `hello` is the only name so
    far. Last-known `nodeInfo` / `metrics` / `inventory` stay after a disconnect.
  - Checked locally: `wrangler dev` + the real connector + `ollama/ollama:0.40.22` (temporary,
    localhost only, removed): 426 / 401 on the probes; hello → hello.ack; the link stayed up on
    runtime-answered pings; nodeInfo, inventory and metrics stored in DO storage and the deadline
    cleared; a second connector replaced the first (4000, first stays down); stopping the hub made
    the connector back off with jitter. The token appeared in no log.
  - 85 Worker tests (45 new; the old "NodeHub answers 501" test now checks `/state`).
  - **Owner action before the next deploy:** `wrangler secret put NODE_TOKEN` (see SEC §6–7).

### 1.6 NodeHub DO — inference
- **Needs:** 1.5.
- **Approach:**
  - **`POST /enqueue`:** parse the body, then check in order: online → `NODE_OFFLINE`; paused →
    `NODE_PAUSED`; rate limit (when `apiKeyId` and `rpmLimit` are set) → `RATE_LIMITED` with
    `retryAfterSec`; queue length ≥ 8 → `QUEUE_FULL` (`retryAfterSec: 10`). Each rejection is a JSON
    error response before any stream starts.
  - **Verify first:** a client disconnect *before the response starts* (queued, model loading,
    non-streaming) must also reach the hub. Spike A did not cover it. Try the incoming
    `request.signal` passed to `stub.fetch`; if it does not work deployed, the Worker calls a hub
    `POST /cancel` (PROTO §9 then gets that row).
  - **Accepted:** build the response in the requested `output` format (PROTO §9). Encoders are pure
    functions `HubEvent → bytes`; 1.6 adds `events`, 3.5 the OpenAI ones, 6.3 `chat`. The stream's
    controller lives in the in-flight or queued entry. The stream's `cancel()` removes a queued entry, or sends
    `inference.cancel { reason: "client_disconnected" }` for a dispatched one.
  - **`hub/queue.ts`** (pure): two FIFOs, `interactive` before `api`. Dispatch while
    `inFlight < concurrency` (1). On dispatch: emit `start { requestId, queueMs }`, send
    `inference.request`, start the first-token timer.
  - **`hub/rateLimiter.ts`** (pure): per-key sliding window in memory (resets on eviction, ADR-011).
  - **Timers** (`setTimeout`, allowed because the DO is awake while a stream is open): queue wait
    60 s, first token 120 s, idle 30 s, max 10 min. On fire: `inference.cancel { reason: "timeout" }`
    to the connector if dispatched, emit `error` with `QUEUE_TIMEOUT` / `TIMEOUT_*`, close, remove.
    Values come from `hub/config.ts`, with an override in the `/enqueue` body so tests use small ones.
  - **Connector frames:**
    - `inference.delta` → emit `delta`; record TTFT (dequeue → first delta) on the first one;
      reset the idle timer.
    - `inference.done` → emit `done` with hub timings (`queueMs`, `ttftMs`, `totalMs`) plus engine
      `loadMs`/`evalMs`, close, dispatch next.
    - `inference.error` → emit `error`, close, dispatch next.
    - Frames for unknown ids are ignored (late frames).
  - **Socket close:** every in-flight and queued request emits `error NODE_DISCONNECTED`.
  - Invariant: every stream ends with exactly one `done` or `error`.
  - **Worker side `adapters/hubClient.ts`:** implements the `HubClient` port. `enqueue(body, signal)`
    → `{ contentType, body: ReadableStream }` with the DO body untouched, or throws an `AppError`
    built from a rejection body. The Worker must never read the body in JS (ADR-015).
- **As built:**
  - `hub/{queue,rate-limiter,inference}.ts`, `hub/encoders/{events,index}.ts`, NodeHub `POST /enqueue`,
    `adapters/hub-client.ts` (`DurableHubClient`) + the `HubClient` port, `publicError` in
    `openai/errors.ts`, `AppError.retryAfterSec` → `Retry-After`. Protocol: optional
    `enqueueBody.timeouts` (can only shorten limits).
  - `InferenceManager` holds the lifecycle outside the DO class (send, clock and timers passed in);
    a single `finish` guarantees exactly one terminal event. Socket attachments carry a
    `connectionId` so a close fails only the requests sent on that socket.
  - Choices approved with the plan: the slot is freed at once after a cancel or timeout; queued
    requests survive a replace; unbuilt formats → 501 `PROTOCOL_ERROR`; `request.signal` is
    listened to as well as `cancel()`: it fires locally (test passes); the deployed check is in 3.5.
  - `record` is accepted but not written (3.6); `logged` is always `false` for now.
  - Checked locally with `wrangler dev` (a throwaway entry adding one route around `DurableHubClient`),
    the real connector and `ollama/ollama:0.40.22` (temporary, localhost only, removed):
    offline → 503 `node_offline`; a real `qwen3:1.7b` answer streamed as events with hub timings;
    two requests at once → the second waited 6 s (`queueMs` 6013) and ran after the first; a client
    abort after 5 deltas reached the connector and Ollama logged `cancel task` (0.6 s after the
    request started). The token appeared in no log.
  - 125 Worker tests (40 new: 20 unit for queue, rate limiter, encoders and the manager; 20 through
    the DO with the test connector); 3 new protocol tests.
- **Tests (scripted fake connector):** happy stream; priority order; queue full; queue timeout;
  first-token and idle timeouts; client cancel, both before and after the first byte → connector
  receives `inference.cancel`; socket close
  mid-stream → `NODE_DISCONNECTED`; late frames ignored; rate limit and `retryAfterSec`; exactly one
  terminal event in every case; offline → immediate rejection.

### 1.7 Dev route
- **Needs:** 1.6; `DEV_TOKEN` secret.
- **Approach:** `POST /dev/chat` with Bearer `DEV_TOKEN` (constant-time compare). Body
  `{ model, messages, options? }` (zod). Calls `hubClient.enqueue` with priority `api`, output format
  `events` and no `record`, and passes the SSE body through (`event: <type>`, `data: <HubEvent JSON>`). The route is mounted only when `DEV_TOKEN` is
  set. Add `"/dev/*"` to `run_worker_first`.
- **Tests:** 401; 503 `NODE_OFFLINE`; streamed events with a fake connector; a client abort reaches
  the connector as `inference.cancel`.
- **As built:**
  - `routes/dev.ts` (token, body cap, zod) → `services/dev-chat.ts` (`devEnqueueBody`: priority
    `api`, format `events`, no `record`, hub `requestId` = the request id) → `HubClient`. The hub
    is an `AppDeps` entry so tests can pass a fake.
  - Choices approved with the plan: `/dev` added to the HTTPS-only paths (D13); defaults
    `maxTokens` 512, `numCtx` 4096, `keepAlive` `"5m"`, `think: false`, caps 4096 / 8192;
    the route is always mounted and answers 404 without `DEV_TOKEN` (optional in the env schema).
  - 15 tests (refusals, offline in < 1 s, stream + defaults, abort → `inference.cancel`,
    `Retry-After` on `queue_full`, service with a fake hub, env).
  - Phase 1 acceptance run locally (real `wrangler dev` config, real connector,
    `ollama/ollama:0.40.22`, removed afterwards): `curl -N` streamed a `qwen3:1.7b` answer;
    killing curl mid-answer → Ollama `cancel task` ~0.15 s later; connector stopped → 503
    `node_offline` in 10 ms; connector restarted → answered again; `wrangler dev` restarted → the
    connector reconnected by itself. Neither token appeared in any log. Note for Windows: Git Bash's
    `timeout -s INT` does not interrupt `curl.exe`; a real Ctrl-C in a terminal does.
  - The deployed run ("from any network") is left for after 1.8: owner sets `NODE_TOKEN` and
    `DEV_TOKEN` with `wrangler secret put`, deploys, runs the connector in Docker.
- **Docs:** API (temporary section, marked "removed in 3.8"), ARCH §8 secrets.

### 1.8 Node compose
- **Needs:** 1.2–1.4, 0.7, D1, D2.
- **Approach:**
  - `apps/connector/Dockerfile`: multi-stage. The build stage uses the repo root as context and runs
    `pnpm install --frozen-lockfile --filter connector...`, then the esbuild bundle. The runtime stage
    is `node:<lts>-slim` with only `dist/`, `USER node`, `CMD ["node","dist/main.cjs"]` (1.2 builds a CJS bundle). Add a
    `.dockerignore`.
  - `infra/node/docker-compose.yml` exactly per NODE §2: pinned Ollama tag, GPU reservations, no
    published Ollama port (debug profile only), named volume (`volumes: ollama: { name: llm-hub-ollama }`,
    which reuses the model pulled in 0.7), healthcheck, and for the connector
    `read_only`, `tmpfs: /tmp`, `cap_drop: [ALL]`, `no-new-privileges`, `env_file`, `depends_on`
    healthy, and `restart: unless-stopped` (D1).
  - `infra/node/.env.example`.
- **Tests:** manual acceptance run (below). Optionally, a CI step that runs `docker compose config`
  to validate the file.
- **As built:**
  - `apps/connector/Dockerfile` (`node:26-slim` both stages, pnpm 12.18.0 via npm, runtime holds only
    `dist/main.cjs`, `USER node`, no `HEALTHCHECK`), `apps/connector/Dockerfile.dockerignore`
    (allowlist), `infra/node/docker-compose.yml` (project name `llm-hub-node`, log rotation 3 × 10 MB,
    `extra_hosts: host.docker.internal:host-gateway`, `debug` profile = `alpine/socat:1.8.0.3`
    forwarder on `127.0.0.1:11434`), `infra/node/.env.example`, CI step "Check node compose file"
    (`docker compose --profile debug config --quiet` on a copy of the example).
  - Checked locally against `wrangler dev` (with `infra/node/.env` pointing at
    `host.docker.internal`, deleted afterwards): Ollama healthy, connector hello'd and sent its
    inventory; `nvidia-smi` works in the container; user `node`, read-only root, only `/tmp`
    writable, no capabilities, `NoNewPrivs`; Ollama has no published port; `curl -N /dev/chat`
    streamed; killing curl → Ollama `cancel task` ~0.18 s later; `compose stop connector` → clean
    SIGTERM shutdown, 503 `node_offline` in 11 ms; `compose start` → answers again; `wrangler dev`
    restarted → reconnected by itself; connector exiting on its own → restarted by Docker
    (`RestartCount` 1); debug profile opened and closed 11434. No token in any log or image layer.
  - Still open: the deployed **Phase 1 acceptance** (owner: secrets, deploy, `infra/node/.env` with
    the `wss://` URL, then the four checks from another network; results go in the PR description).

**Phase 1 acceptance:** run the four checks from ROADMAP against the deployed Worker and record the
results in the commit or PR description.

- **Status (2026-12-19):** the connector joins over `wss`; streaming, Ctrl-C and the offline check work.
  For a later test:
  - **Reconnect:** `compose stop connector`, then `start`.
  - **Connector shutdown:** on `compose down` the connector closed its socket but was killed about 4 s
    later (exit code 137) instead of exiting by itself. **Cause found and fixed (2026-12-20):** NodeHub
    never answered the connector's close frame, so `ws` waited its default 30 s. The hub now answers,
    and the connector waits at most 1 s. Tests: `contract/node-socket.test.ts` (workerd's own test
    sockets do not show the problem) and the connector's shutdown tests. To check at the next deploy:
    `compose stop connector` → `Exited (0)`.

---

## Phase 2 — Admin authentication and app shell

### 2.1 Schema + migrations
- **Needs:** 0.3.
- **Approach:** Drizzle schema in `src/db/schema.ts` for `admin_user`, `recovery_codes`, `sessions`,
  `login_attempts`, `audit_log`, with every column and index from DM. Booleans use
  `mode: "boolean"`; JSON columns use `mode: "json"` plus zod at the repository edge.
  `drizzle.config.ts` (`dialect: "sqlite"`, output `migrations/`). `pnpm db:generate`, review the
  SQL by hand, `pnpm db:migrate:local`. Test setup applies migrations with `readD1Migrations` +
  `applyD1Migrations`. Repositories: `repositories/{admin,sessions,loginAttempts,audit}.ts`, returning
  plain objects. Switch the 1.5 audit writes to `audit_log`.
- **Deps:** `drizzle-orm` (ORM, ADR-007). Dev: `drizzle-kit` (migration generation).
- **Tests:** migrations apply on a fresh D1; repository round trips; the single-admin constraint is
  enforced by the insert path.
- **Docs:** CLAUDE.md commands if the db scripts change.
- **As built:**
  - `drizzle-orm` ^0.45.4, `drizzle-kit` ^0.31.11 (1.0 is still beta). `src/db/schema.ts`,
    `src/db/client.ts` (`dbFor`), `drizzle.config.ts`, `migrations/0000_init.sql` (reviewed: five
    tables, DATA_MODEL indexes + the username unique index, both FKs `ON DELETE CASCADE`).
  - Repositories: `admin.ts` (single-admin insert, TOTP secret / enable / `advanceTotpCounter`
    as one conditional update, password), `sessions.ts`, `login-attempts.ts` (failure counts by IP
    and in total), `audit.ts` (flat `details` checked with zod both ways). Service ports come
    with 2.4.
  - NodeHub writes `node.connected` / `node.replaced` / `node.disconnected` to `audit_log` via
    `ctx.waitUntil`; the route no longer logs `node.connected`.
  - `pnpm db:generate` / `db:migrate:local` / `db:migrate:remote` are real. Tests run on the
    migrated schema (`readD1Migrations` + `applyD1Migrations` setup file).
  - 15 tests (13 repository/migration, 2 NodeHub audit incl. a failing audit table). Checked
    locally: `db:migrate:local` applied `0000_init.sql`; the Docker connector against
    `wrangler dev` produced `node.connected` (IP 127.0.0.1) and `node.disconnected` rows.
  - Owner, before the next deploy: `pnpm db:migrate:remote`.

### 2.2 Crypto adapter
- **Needs:** 0.6 (iteration count).
- **Approach:** `adapters/crypto.ts` implements the `Crypto` port with WebCrypto only:
  - random bytes, SHA-256, HMAC-SHA256, AES-256-GCM (`iv.ciphertext` b64url, random 96-bit IV);
  - `timingSafeEqual` (Workers' `crypto.subtle.timingSafeEqual`, with a constant-time fallback for
    Node so the script can share code);
  - PBKDF2 hash string `pbkdf2-sha256$<iter>$<salt>$<hash>` with parse/verify/needs-rehash;
    default `PBKDF2_ITERATIONS = 15_000` (ADR-009 addendum); parse rejects iterations > 100,000
    (only the deployed runtime enforces that cap; local `wrangler dev` and Node do not);
  - TOTP: HOTP dynamic truncation, SHA-1, 6 digits, 30 s, ±1 step, returns the matched counter;
  - Base32 (RFC 4648, about 30 lines, no dependency); `otpauth://` URL builder; b64url helpers.
  - The pure PBKDF2/encoding code lives in `src/lib/` so `scripts/admin-create.ts` can import it
    (Node also has `globalThis.crypto.subtle`).
- **Deps:** none.
- **Tests:** RFC 6238 Appendix B vectors (SHA-1); RFC 4226 HOTP vectors; known PBKDF2-SHA256
  vectors; iterations > 100,000 rejected; AES-GCM round trip and tamper rejection; base32 round trip; hash-string parsing; ±1 step
  window.

- **As built:**
  - `src/lib/{encoding,compare,password,totp}.ts` (pure, Workers + Node), the `Crypto` port in
    `services/ports.ts`, `adapters/crypto.ts` (`webCrypto`). No dependencies.
  - Choices approved with the plan: one `Crypto` port; a malformed stored hash throws;
    `TOTP_ENC_KEY` / `API_KEY_PEPPER` enter the env schema in 2.4 / 3.3; recovery-code and
    session-token formats are decided in 2.4.
  - 47 tests: RFC 4648 base32, RFC 4226 HOTP, RFC 6238 TOTP (SHA-1), RFC 7914 PBKDF2-SHA256,
    FIPS 180-2 SHA-256, RFC 4231 HMAC-SHA256, AES-GCM tamper/IV/key-length, window and replay,
    hash-string parsing. One 15,000-iteration verify took 6 ms in local workerd (informational;
    the deployed figure is Spike B's).

### 2.3 `scripts/admin-create.ts`
- **Needs:** 2.1, 2.2.
- **Approach:** run with `tsx`, flags `--local` / `--remote`.
  - Prompts for a username (validated) and either a password (≥ 16 chars, input not echoed) or
    "generate" (24 random chars, printed once).
  - Hashes with the shared PBKDF2 code and `PBKDF2_ITERATIONS` (15,000, from Spike B).
  - Writes a temp `.sql` file containing
    `INSERT … SELECT … WHERE NOT EXISTS (SELECT 1 FROM admin_user)`, with values escaped by one
    tested function.
  - Runs `wrangler d1 execute llm-hub --file <tmp> --local|--remote` (a file avoids shell quoting
    problems, including on Windows), then deletes the temp file. Reports whether a row was inserted.
  - `totp_enabled = 0`.
- **Tests:** SQL builder escaping; password rules; generator length and alphabet. No wrangler call
  in tests.

- **As built:**
  - `apps/worker/scripts/admin-create.ts` (Node CLI, `tsx`; own `scripts/tsconfig.json` with Node
    types, part of the Worker's `typecheck` and lint) and the pure `src/lib/admin-bootstrap.ts`
    (username/password rules, generator, `sqlString`, `buildAdminInsertSql`, `adminIdFrom`).
    Dev deps: `tsx`, `@types/node`.
  - Choices approved with the plan: the script lives in `apps/worker/scripts/` (CLAUDE.md layout
    updated); escaped SQL file (no binding with `--file`); empty password = generate; `--remote`
    needs `yes`.
  - Found while checking: `wrangler d1 execute --file --json` reports no change count locally, so
    the script reads the admin id back instead of parsing counts.
  - 30 tests (the generated SQL runs against the test D1, incl. an injection string and a second
    insert that changes nothing). Checked locally with piped input: created, "already exists",
    created with a generated password; temp folder removed; `--remote` answered `no` sends
    nothing. The throwaway rows were deleted; local D1 has no admin.

### 2.4 Auth service + routes
- **Needs:** 2.1–2.3; D5; `TOTP_ENC_KEY` secret.
- **Approach:** `services/auth.ts` + `services/sessions.ts`; routes in `routes/api/auth.ts`
  (API Auth table).
  - **login:**
    1. Lockout check from `login_attempts`: per IP, 5 failures in 15 min; global, 20 failures in
       15 min → 429 `locked_out`.
    2. Look up the user; for an unknown username, verify against a dummy hash (no timing
       enumeration).
    3. Record the attempt and audit failures.
    4. On success: rehash if the stored iteration count is lower; create a session with
       `mfa_passed=0`.
    5. Respond `{ mfaRequired: true, enrollmentRequired }`.
  - **totp/verify:** accept a code (counter > `totp_last_counter`, ±1 step) or a recovery code
    (SHA-256 lookup, unused, then mark used). On success, delete the stage-1 session and issue a
    **new** token with `mfa_passed=1` (fixation defense, SEC §3). Failures count toward lockout
    (`stage = "totp"`).
  - **enroll:** only while TOTP is not enabled. A 20-byte secret is stored encrypted but not yet
    active; return `otpauthUrl` and `secretBase32`.
  - **enroll/confirm:** verify the code, set `totp_enabled=1`, return 8 recovery codes (only their
    hashes are stored), and rotate the session per D5.
  - **logout, me, password change** (verify current, ≥ 16 chars, revoke other sessions),
    **revoke-others.**
  - **Session lifetime:** 7 days absolute, 24 h idle; `last_seen_at` written at most every 5 min.
    Cookie `__Host-session=…; Path=/; Secure; HttpOnly; SameSite=Strict`.
  - Every state change is audited (`auth.*`).
- **Tests (must-have paths):** lockout per IP and global, and that a success does not reset the
  counters; fixation (the token changes after TOTP and the old one is dead); absolute and idle expiry
  with a fake clock; TOTP replay rejected; recovery code single use; an unknown user still runs one
  PBKDF2 (spy on the port); password change revokes other sessions; enrollment only while disabled.
- **As built:**
  - `TOTP_ENC_KEY` is required in the env schema (standard base64 of 32 bytes); `.dev.vars.example`
    and the test bindings have it.
  - Store ports in `services/ports.ts` (`AdminStore`, `SessionStore`, `LoginAttemptStore`,
    `RecoveryCodeStore`, `AuditLog`), implemented by the repositories; new
    `repositories/recovery-codes.ts`; `LoginAttemptRepository.nthNewestFailureAt` gives both the
    lock and `Retry-After`; `AdminRepository.findById`.
  - `composition.ts` builds the services per request; `createApp` takes partial deps (`crypto`
    added). `middleware/session-auth.ts` has the cookie helpers and a per-route
    `session(level)` check (`optional`, `mfaPending`, `full`), which 2.5 turns into the default.
  - New error code `invalid_credentials` (401). Stage-1 sessions live 15 min. Locked-out requests
    are not recorded. Audit never stores the attempted username. Details: SECURITY §2–3, API Auth.
  - 27 tests: 20 service tests with in-memory fakes, a fake clock and a spying crypto; 7 route tests
    through the app with real D1 (whole journey, rotation, recovery code, error codes, lockout,
    password change, nothing secret at rest or in audit).
  - Checked against `wrangler dev` with a throwaway admin: login → enroll → confirm → me → logout,
    login → recovery code, 6 wrong passwords → 429 `Retry-After: 900`; no secrets in the log. The
    throwaway rows were deleted.
  - Before the next deploy: `wrangler secret put TOTP_ENC_KEY`.

### 2.5 Middleware
- **Needs:** 2.4; D4.
- **Approach:**
  - **`sessionAuth`:** cookie → SHA-256 → session row; check expiry and idle; attach to the context.
    Routes declare an access level (`public`, `mfaPending`, `full`, default `full`) through a small
    route-meta helper. A session with `mfa_passed=0` gets `mfa_required` on `full` routes.
  - **`csrf`:** on POST/PUT/PATCH/DELETE under `/api`, `Origin` must exist and equal the request's
    own origin, and `Content-Type` must be `application/json`. No CORS headers anywhere on `/api`.
  - `Cache-Control: no-store` is already set in 0.3; verify it here.
  - **Dev (D4):** the Vite proxy rewrites the `Origin` header for `/api` to the target origin.
- **Tests:** a route-table test that lists every registered `/api` route and asserts each is
  protected unless it is in the API public/mfa-pending list (keeps SEC §14 item 1 true as routes are
  added); CSRF with wrong Origin, missing Origin, and form content type → rejected; `mfa_required`
  vs `unauthenticated` responses.
- **As built:**
  - The access levels are one table, `API_ACCESS` in `middleware/session-auth.ts`, rather than a
    per-route helper: a global Hono middleware cannot read a route's own metadata before the route
    matches, so a route registered without the helper would be open. Default `full`, unknown
    `/api` paths included (401 without a session, 404 with a full one). `logout` is *public*.
  - `sessionAuth` and `csrf` are global; order: request id → security headers → env check →
    HTTPS → CSRF → session → routes. The 2.4 per-route `session(level)` is gone; handlers read the
    session from the context, and login reuses it to replace the browser's earlier session.
  - CSRF failure is 403 `forbidden` (existing code). JSON is required on bodiless mutating
    requests too.
  - Tests: `api-access.test.ts` (the table equals the list in the test; every registered `/api`
    route without a session, with a stage-1 one and with a full one), `csrf.test.ts` (wrong,
    foreign-scheme, `null` and missing Origin; form, multipart, text and missing content types;
    refused before D1; no CORS headers; `no-store`). Older tests that used throwaway `/api`
    routes now send a session or use another path.
  - Checked through `pnpm dev`'s real Vite proxy: login, `me`, logout with the browser's origin;
    foreign origin, no origin and form content type → 403; stage-1 session on a full route →
    `mfa_required`; direct to the Worker the dev-server origin is refused.

### 2.6 SPA: auth + app shell
- **Needs:** 2.5, 0.4.
- **Approach:**
  - `lib/api.ts`: a fetch wrapper (JSON, same-origin, typed `ApiError` from the `/api` error shape).
  - Query hooks per resource. `useMe()` drives the route guards: unauthenticated → `/login`;
    `mfaPassed=false` → TOTP prompt or enrollment.
  - Pages: Login, TOTP enroll (QR drawn on the client from `otpauthUrl`, plus the manual secret),
    TOTP prompt (code or recovery code), recovery codes (shown once, copy/download, and an
    "I saved them" checkbox required to continue).
  - Authenticated layout with nav (Dashboard, Apps, Models, Chat, Playground, Settings; placeholders
    for now). Settings: change password, revoke other sessions.
  - shadcn components: button, input, label, card, dialog, form, sonner.
- **Deps:** `qrcode` (renders the TOTP QR on the client; SEC §8 forbids third-party services);
  `react-hook-form`, `@hookform/resolvers` (shadcn form pattern with zod).
- **Tests:** guard redirects for each `me` state; the login → TOTP flow with a mocked fetch; recovery
  codes are not kept after leaving the page.
- **As built:**
  - `lib/api.ts`: `apiFetch` (same-origin, `Content-Type: application/json` on every mutating call,
    zod-checked answers, typed `ApiError` with `retryAfterSec`; unexpected bodies and network
    failures become `ApiError` too), `authApi` (one function per endpoint; `me` returns `null` on
    401) and `authErrorMessage` (short sentences; lockout shows the minutes left).
  - Guards: `useMe()` (TanStack Query) and `destinationFor(me)`. `RequireFullSession` wraps every app
    page; the three login steps redirect themselves. A 401 `unauthenticated` from any query or
    mutation sets the cached user to `null` (QueryClient caches), so the guard sends the user to
    /login; leaving the app (logout or ended session) removes every other cached query and the
    mutation cache.
  - Enrollment starts on a button (not on mount: StrictMode would enroll twice and show a replaced
    secret). The QR is an SVG data URL from `qrcode`, loaded on demand (its own 23 kB chunk). The
    TOTP secret and the recovery codes are kept only in the page's state: both mutations write into
    state and return nothing, so TanStack Query's mutation cache never holds them (a test checks
    the query and mutation caches and web storage after leaving the page). "Continue" needs the
    "I saved them" box; copy and a `.txt` download are offered.
  - Settings: password change (16–1024 characters, must differ, typed twice; checked before
    sending) and "Sign out other sessions" with the count. No session list (API has no endpoint).
  - Choices (approved): plain controlled forms checked on submit (small functions; zod only validates server answers) instead of react-hook-form;
    inline messages instead of sonner; guard components instead of router loaders.
  - Dependencies: `qrcode`, `@types/qrcode`; shadcn `input`, `label`, `checkbox`, `alert` (the
    shadcn CLI wrote them to a literal `@/` folder on Windows; moved to `src/components/ui/`).
  - 25 new web tests (37 in total): API client, guards for every `me` state, login → verify,
    recovery code, error and lockout messages, enrollment and the codes' lifetime, layout, logout,
    ended session, 404 inside the layout, settings.
  - Checked in the built-in browser against `pnpm dev` with a throwaway admin: login → enroll (QR
    shown, code from the secret) → recovery codes → dashboard; reload on /settings keeps the session
    (the `__Host-` cookie works on http://localhost); password change; sign out others; logout;
    login with the new password and a recovery code typed in capitals; narrow (375 px) layout
    wraps the nav. The throwaway rows were deleted.
  - Main JS chunk was 507 kB, just over Vite's 500 kB warning; split by route in 3.7 (488 kB).

**Phase 2 acceptance:** ROADMAP Phase 2 checks; tick the auth items in SEC §14.

- **Status (2026-12-19):** checked on the deployed Worker: logged-out `/api` routes → 401, wrong or missing
  origin and form bodies → 403, plain `http://` → 403; password + TOTP login, logout and login again.
  Not checked there: lockout and session expiry (covered by automated tests). SEC §14 not ticked yet.

---

## Phase 3 — Applications, API keys, public `/v1`, usage logging

### 3.1 Schema
- **Needs:** 2.1.
- **Approach:** add `applications`, `api_keys`, `key_usage_monthly`, `models`, `model_aliases`,
  `request_logs` exactly as in DM (defaults, composite PK, all listed indexes). Use one migration.
  `model_aliases.model_name` FK → `models.name`.
- **Tests:** migration applies; the indexes exist (check `sqlite_master`).

- **As built:**
  - `migrations/0001_apps_keys_models_logs.sql`: new tables and indexes only, no existing table is
    touched. Apply it to the deployed D1 (`pnpm db:migrate:remote`) before deploying 3.2 or later.
  - Choices approved with the plan: `request_logs.model` is nullable (NULL for `model_not_found`; DM
    said NOT NULL); only requests with a valid body get a row (3.6 implements it); no foreign keys on
    `request_logs`; no cascades, so deleting a model that has an alias fails.
  - JSON columns have TypeScript types only; their zod checks come with the repositories (3.2, 3.3).
  - 8 new tests in `test/db.test.ts`: defaults (a new model is hidden), JSON allowlist and SQL NULL,
    unique names and key ids, foreign keys, the monthly upsert, the exact `request_logs` columns.

### 3.2 Inventory sync + minimal models API
- **Needs:** 3.1, 1.5.
- **Approach:** `services/models.ts`:
  - `syncInventory(inventory, now)` is one `db.batch`. Each model is upserted with
    `ON CONFLICT(name) DO UPDATE` that sets only engine metadata (`installed=1`, family, size,
    capabilities, `last_seen_at`); owner settings stay untouched. Models missing from the inventory
    get `installed=0`.
  - Called on `GET /api/models` (using `/state` from the hub) and after ops (5.3).
  - Routes: `GET /api/models` (D1 config merged with live `loaded`/`vramMb`);
    `PATCH /api/models/:name` with `{ exposed }` only for now; aliases `GET`, `PUT`, `DELETE`.
  - Alias rules: the regex from DM; must not match a model name; the target model must exist.
- **Note:** `/v1` reads the `models` table, so a model pulled outside the dashboard is invisible to
  `/v1` until the next sync. That is fine, because it must be exposed from the dashboard first anyway.
- **Tests:** sync keeps owner settings; sync marks missing models; alias validation, collision, and
  unknown target; merged live state.

- **As built:**
  - `services/models.ts` (pure `planSync`, `ModelService`), `repositories/{models,aliases}.ts`,
    `routes/api/models.ts`; `HubClient.state()` reads the hub's `/state`. Body, path and IP parsing
    moved from the auth routes to `routes/api/http.ts`.
  - Choices approved with the plan: write only what changed, `last_seen_at` at most hourly; a model
    that comes back keeps `exposed`; `PATCH` refuses fields other than `exposed` until 5.3; an alias
    may point to a hidden model; audit `model.update`, `alias.set`, `alias.delete`.
  - Metrics received before the current connection are ignored, so a reconnect does not show
    models as loaded that are not.
  - The sync is one `db.batch`, which D1 counts as one query against the 50 per invocation.
  - For 5.3: call the same sync after a successful op; the inventory's `contextLength` (the model's
    own maximum) is not stored, but is the upper bound for the `contextLength` setting.
  - 19 tests in `test/models.test.ts`, two of them with the real hub and a test connector.

### 3.3 Apps + keys services/routes
- **Needs:** 3.1, 2.2; `API_KEY_PEPPER` secret.
- **Approach:**
  - `services/apps.ts`, `services/keys.ts`; routes per the API Apps table.
  - Key generation (SEC §5): `keyId` = 12 Crockford base32 chars from 60 random bits; secret =
    32 bytes b64url; full key `llmh_<keyId>_<secret>`. Store `secret_hmac` and `last4`. Return the
    plaintext once in the create response.
  - Archive sets `archived_at` and revokes all keys in one batch. Revoke is idempotent.
  - The list query returns key counts and last-used with one `GROUP BY` (no N+1).
  - Audit `app.*` and `key.create` / `key.revoke`. Name/description limits from SEC §10.
- **Tests:** the plaintext key appears only in the create response; key format regex; archive
  revokes all keys; list counts; validation limits.

- **As built:**
  - `lib/api-key.ts` (generate, `apiKeyId` parser for 3.4), `services/{apps,keys}.ts`,
    `repositories/{apps,api-keys}.ts`, `routes/api/apps.ts`. `API_KEY_PEPPER` is in the env schema.
  - Choices approved with the plan: allowlist entries must exist when saved (entries a key already
    has stay valid); archived apps can only be renamed or described; limits as in API "Applications
    & keys"; revoked keys cannot be edited.
  - **Found on the way:** Drizzle's "Failed query" message contains the bound values, and unexpected
    errors and failed audit writes were logged with it. `errorText` (`log.ts`) now cuts them off
    (SEC §11).
  - **Owner:** set `API_KEY_PEPPER` on the deployed Worker before deploying 3.3 or later; without it
    every Worker route answers 500.
  - For 3.4: `ApiKeyRecord` has no HMAC on purpose; add a separate lookup by `key_id` that returns it
    with the app's `archived_at`.

### 3.4 API key middleware
- **Needs:** 3.3; D6.
- **Approach:** `middleware/apikey-auth.ts`:
  1. Parse `Authorization: Bearer llmh_<keyId>_<secret>` with a regex.
  2. Load the key row joined with its application by `key_id`.
  3. HMAC the full key and compare with `timingSafeEqual`.
  4. Check `revoked_at`, `expires_at`, and the app's `archived_at`.
  - Every failure returns the same 401 `invalid_api_key` body.
  - Update `last_used_at` with `waitUntil`, only if it is more than 60 s old.
  - Attach `{ apiKeyId, appId, allowedModels, rpmLimit, monthlyTokenQuota }` to the context.
- **Tests (must-have):** missing, malformed, unknown `keyId`, wrong secret, revoked, expired, archived
  app → byte-identical 401 bodies; `last_used_at` throttling.

- **As built:**
  - `services/api-key-auth.ts` (`ApiKeyAuthenticator`), `middleware/apikey-auth.ts`, and
    `findForAuth` / `touchLastUsed` in `repositories/api-keys.ts`. Routes read `c.get("apiKey")`
    (`AuthenticatedKey`, whose `keyId` is also in the access log).
  - D6 settled. Every `/v1` path needs a key, so unknown ones answer 401 without it. D1 failure →
    503 `storage_unavailable` (`storageUnavailable()` in `errors.ts`, for 3.5 to reuse).
  - `last_used_at` counts every authenticated request, also one refused later (e.g. 400). The update
    has the 60 s condition in SQL as well, so parallel requests write once.
  - 13 new tests; `test/api-key-helpers.ts` has `newApiKey` and `callV1` for 3.5 and later.

### 3.5 `/v1/models` and `/v1/chat/completions`
- **Needs:** 3.2, 3.4, 1.6.
- **Verify first (moved from 1.6):** deployed, a client disconnect *before the response starts*
  (queued, model loading, `openai-json`) must reach the hub. 1.6 passes the Worker's
  `request.signal` to the stub and NodeHub listens to it (works locally and in tests). If it does
  not fire deployed, add a hub `POST /cancel` called by the Worker (PROTO §9 then gets that row).
- **Approach:**
  - **`openai/schema.ts`:**
    - Check the rejected list (`tools`, `tool_choice`, `functions`, `function_call`,
      `response_format`, `logprobs`, `top_logprobs`, `n > 1`, image/audio parts) first →
      400 `unsupported_parameter` with `param`.
    - Then the zod schema of supported fields (API §1). Text parts are joined with `\n`.
      Other unknown fields are ignored.
  - **Body limit:** check `Content-Length`, then a streaming read capped at 1 MB → 413.
  - **`services/inference.ts`:**
    1. Resolve alias, then model name (installed and exposed, else 404).
    2. Allowlist: the requested string or the resolved name must be listed, else 403.
    3. Quota: current month's tokens ≥ quota → 429 `quota_exceeded`.
    4. `maxTokens = min(request ?? model.max_output_tokens, model.max_output_tokens)`.
    5. Params: model `default_params` overlaid with the request; `numCtx = model.context_length`;
       note from 1.3: with `think` unset, thinking models still think and the thinking tokens count
       against `maxTokens`, so decide the `think` default per model (e.g. `false` for `chat-default`);
       `keepAlive` default `"5m"` (NODE §2).
    6. Enqueue with priority `api`, `apiKeyId`, `rpmLimit`, the output format (`openai-sse` or
       `openai-json`) and `record`; return the hub's body unchanged.
  - **Streaming (`openai/sse.ts`, `openai/chunks.ts`, pure, called by the hub):** `id = "chatcmpl-" + requestId`,
    `created` in seconds, `model` echoes the request.
    - First chunk carries the assistant role; content deltas follow (reasoning is dropped); then the
      finish chunk; then the usage chunk if `include_usage`; then `data: [DONE]`.
    - An error after the start → one error event, then close with no `[DONE]`.
  - **Non-streaming:** the hub concatenates the deltas into one `chat.completion` JSON. Errors before the
    start use the HTTP status mapping in `openai/errors.ts` (API table, including `Retry-After`).
  - **`GET /v1/models`:** exposed and installed models plus aliases, filtered by the allowlist.
  - **Per D6 (settled in 3.4):** the key is already checked; load model, alias and usage in one batch.
  - `MODEL_NOT_FOUND` from the engine also triggers an inventory refresh (`node.refresh`).
- **As built:**
  - `openai/schema.ts`, `openai/completion.ts` (both encoders, pure, used by `hub/encoders`),
    `services/inference.ts`, `repositories/serving.ts` (alias + model + usage in one batch; usage is
    read only for keys with a quota), `routes/v1.ts`, `hub/response-sink.ts` (holds the response
    back until the first text; an earlier error becomes a JSON rejection with its public status).
  - Choices approved with the plan: `think` is `false` unless the model's `default_params` say
    otherwise; unsupported fields are accepted when they ask for nothing (API §1); the Worker calls
    `POST /cancel` when the client leaves before the response starts (PROTO §9).
  - Body limit 1,000,000 bytes, below the 1 MiB frame limit, so an accepted body always fits a frame.
  - Engine failures reach `/v1` clients with a fixed message (`publicMessage`).
  - `record` is sent; the hub ignores it until 3.6, which must also set `logged` for failures after
    acceptance (`ResponseSink.refuse`). The quota check has no effect before 3.6 writes usage.
  - Checked locally with the built connector and `qwen3:1.7b` (temporary Ollama container, throwaway
    D1): JSON, SSE with usage, `length`, `stop`, 404, and an abort mid-stream that reached the
    connector. With a cold model the first answer took 96 s, so three requests behind it ended with
    503 `queue_timeout` after 60 s, as designed.
- **Open, at the next deploy:** abort a `/v1` request while it is queued or the model is loading, also
  a non-streaming one, and check that the connector logs the cancel. This cannot be checked on this
  PC: workerd on Windows fires `request.signal` only when a write to the client fails, so never while
  a request waits (seen with a minimal Worker, with and without `wrangler dev`). The tests cover the
  Worker and hub side with an aborted signal and `POST /cancel`.
- **Tests:** accept/reject tables for the schema; golden SSE output (with and without usage);
  non-stream JSON; every row of the error mapping table; allowlist by alias and by name; quota;
  max-token cap; reasoning dropped; end to end with a fake connector.

### 3.6 Usage logging
- **Needs:** 3.5.
- **Settled in 3.1:** only requests with a valid body are logged (DM `request_logs`); `model` is NULL
  for `model_not_found`.
- **Approach:** `services/usage.ts` `recordRequest(entry)` is one `db.batch`: insert into
  `request_logs` and, for API keys, upsert `key_usage_monthly`
  (`ON CONFLICT DO UPDATE SET requests = requests + 1, tokens = tokens + ?`).
  - Called by the hub (ADR-015) when a request it accepted finishes, errors, or is cancelled; a
    cancel is logged with status `cancelled` and HTTP 499.
  - Called by the Worker in `ctx.waitUntil` for requests the hub never accepted (rejected before
    enqueue, or an `/enqueue` rejection such as `QUEUE_FULL`). Each request is logged exactly once:
    the Worker skips rejections with `logged: true` (failures after queueing, such as
    `QUEUE_TIMEOUT`, which the hub has logged).
  - `tokens_per_sec = completion_tokens / (eval_ms / 1000)`.
  - A D1 failure is logged and never reaches the client.
- **As built:**
  - `services/usage.ts` (pure `endedUsage`, plus `recordEnd` for the hub and `recordRefusal` for the
    Worker), `repositories/usage.ts`. `InferenceManager` reports each accepted request once through
    `deps.ended`; NodeHub writes it in `ctx.waitUntil`.
  - `HubError.logged` (`errors.ts`) tells the Worker whether the hub logs a failure. The Worker's
    insert keeps an existing row, so a request is never logged twice.
  - `InferenceService.chat` now takes a `CallContext` (request id, signal, `defer` = `waitUntil`).
    `RateLimiter` moved to `lib/`: the Worker uses it for the refusal limit too.
  - Choices approved with the plan: at most 10 refusal rows per key and minute; no tokens for
    cancelled or failed requests; `http_status` is the failure's, not the 200 already sent (DM).
  - `test/v1-helpers.ts` has the shared setup for end-to-end `/v1` tests.
- **Tests:** exactly one row for ok, error, cancel, queue timeout, and pre-queue rejection; the
  monthly upsert adds up; no
  content columns exist.

### 3.7 SPA: apps, keys, minimal models
- **Needs:** 3.2, 3.3, 2.6.
- **Approach:**
  - Applications list and detail; create/edit/archive app.
  - Create-key dialog: the plaintext key is shown once with a copy button and a warning. It lives
    only in component state (never in the query cache or storage) and is cleared on close.
  - Revoke with confirm. Edit limits and allowlist (multi-select of models and aliases).
  - Models page (minimal): list, exposed toggle, alias editor.
- **As built:**
  - `routes/apps/` (list, detail, app and key dialogs) and `routes/models/` (list, aliases);
    `lib/serving-api.ts` (calls), `hooks/use-serving.ts` (queries), `lib/key-form.ts` (pure form
    rules), `lib/limits.ts` (the Worker's limits; `test/limits.test.ts` compares the two).
    `components/confirm-dialog.tsx` asks before revoking, archiving and deleting.
  - Choices approved with the plan: the new-key dialog closes only with "I've saved this key" (not
    with Escape or a click outside); expiry is never, 30 days, 90 days, 1 year or a date (until the
    end of that day, local time); hiding a model asks only when an alias points to it.
  - The create mutation returns nothing, so the key never enters TanStack Query's mutation cache.
  - The exposed switch updates the cached row from the answer: reading `GET /api/models` again could
    start another inventory sync. The alias form refuses a name that exists, because `PUT` would
    silently point it to the new model.
  - Plain controlled forms as in 2.6; a native `<select>`. No new dependencies.
  - Checked in the built-in browser against the built SPA on `wrangler dev` (real CSP), with the real
    connector, a fake Ollama and a throwaway database: expose, alias, app, key, `/v1` call with that
    key (200 for the allowed alias, 403 for another model, 401 once revoked), archive, offline, 375 px.
  - Not shown: this month's tokens next to a key's quota; the API does not return them (see 4.1).
- **Tests:** the key is gone after the dialog closes (page, both caches, storage); the revoke, archive
  and hide confirm flows; form validation matches the server limits; only changed fields are sent.

### 3.8 Remove `/dev/chat` and `DEV_TOKEN`
- **Needs:** 3.5.
- **Approach:** delete the route (`routes/dev.ts`, `services/dev-chat.ts`, the `AppDeps.hub`
  wiring if nothing else uses it), its tests, the env schema entry, `"/dev/*"` in
  `run_worker_first`, and `/dev` in the HTTPS-only paths (`middleware/https-only.ts`). Owner runs `wrangler secret delete DEV_TOKEN`. Update API, ARCH §8, SEC §7.
- **As built:**
  - As above. `AppDeps.hub` stays: `/v1` and the models service use it.
  - Choices approved with the plan: the hub's `events` output format stays for the hub's tests (see
    6.3); the deployed secret is deleted after the next deploy, so `/dev/chat` works until `/v1` is live.
  - The env schema ignores a leftover `DEV_TOKEN`, so the order of deploy and delete does not matter.
  - The `types` script reads secret names from `.dev.vars.example` instead of the local `.dev.vars`,
    so the generated file is the same on every machine.
  - **Owner, after the next deploy:** `pnpm exec wrangler secret delete DEV_TOKEN` in `apps/worker`.
    The `DEV_TOKEN` line in the local `.dev.vars` can go at any time.
- **Tests:** `/dev/chat` answers 404 even with the old secret set; a leftover secret is ignored.

### 3.9 Contract test
- **Needs:** 3.5.
- **Approach:** a Node-side test job (separate Vitest project) that:
  - starts the Worker with wrangler's programmatic dev server and local D1;
  - applies migrations and seeds an app, a key, an exposed model and an alias;
  - runs a fake connector (Node `ws` client scripted to stream deltas);
  - calls the endpoint with the official `openai` SDK, stream and non-stream, plus one error case.
  - Runs in CI.
- **As built:**
  - `apps/worker/contract/`: `harness.ts` (the real Worker from wrangler's `createTestHarness`, own
    secrets, temporary database), `fake-node.ts` (the PC as a scripted `ws` client) and
    `openai-sdk.test.ts`. Own Vitest and TypeScript config, because it runs in Node.
  - Choices approved with the plan: a scripted connector rather than the real one with a fake Ollama;
    part of `pnpm test` (about 6 s), so CI needs no change. Alone: `pnpm --filter @llm-hub/worker
    test:contract`.
  - Keys come from the app's own services; models, the alias and the used-up quota are inserted.
  - Covers models, JSON, streaming (also the SDK's `.stream()` helper), a disconnect and an abort
    mid-answer, and the SDK's error class and `code` for 400, 401, 403, 404, 429 and 503. `/v1` needed
    no change. Breaking the encoder on purpose (four ways) made the tests fail.
  - Idea, not decided: accept the role `developer` as `system`. Newer OpenAI examples use it; `/v1`
    answers 400.
- **Deps (dev):** `openai` (the SDK the API must be compatible with, ADR-008; pinned, so that updating
  it is a deliberate step), `ws` and `@types/ws` (the fake connector; the connector uses them too).

**Phase 3 acceptance:** ROADMAP Phase 3 checks against the deployed URL with the Python and Node SDKs
(scripts: API §1 "Using an OpenAI SDK").

---

## Phase 4 — Dashboard

### 4.1 Usage service/routes
- **Needs:** 3.6.
- **Approach:**
  - **`GET /api/usage/summary`:** zod query; range ≤ 90 days; `groupBy` day, model or app. Day buckets
    use `at / 86400000` (UTC). Each bucket returns `requests`, token sums, `errors`, `avg(ttft_ms)`
    and `avg(tokens_per_sec)`, plus totals.
  - **`GET /api/usage/requests`:** filters `appId`, `model`, `status`, `source`, newest first.
    Opaque cursor = b64url of `(at, id)`.
  - Every query filters on `at` first, so the DM indexes apply.
  - Consider returning each key's tokens this month (`key_usage_monthly`), so 4.5 can show them next
    to the quota on the application page.
- **As built** (choices approved with the plan; API "Usage & logs"):
  - Days start at the owner's midnight (`utcOffset`), not at UTC midnight. Quota months stay UTC.
  - Averages leave out cold starts and unfinished requests; `coldStarts` counts the former. The first
    request took 55 s to its first token and the second 0.2 s, so a plain average says nothing.
  - `GET /api/audit` is built here: the dashboard needs it and no task had it. The old
    `AuditRepository.list(before)` could skip rows that shared a millisecond at a page break.
  - The key list has `monthRequests` and `monthTokens`.
  - One query per summary; the service adds empty days and works out the totals. Shared paging is in
    `services/paging.ts` and `repositories/paging.ts`.
  - D1 binds JavaScript numbers as REAL, so a division on a bound number needs a `cast` to stay whole.
- **Tests:** aggregates match seeded rows; range limit; cursor paging has no gaps or duplicates;
  `EXPLAIN QUERY PLAN` uses an index for each filter combination.

### 4.2 Node routes
- **Needs:** 1.6; D7.
- **Approach:**
  - `GET /api/node` maps the DO `/state` to the API shape.
  - `POST /api/node/pause`: the DO stores `paused=true`; new enqueues get `NODE_PAUSED`; queued ones
    are handled per D7; in-flight ones finish; when in-flight reaches 0, the DO sends
    `model.unload_all` (as an op once 5.2 exists; until then a direct frame).
  - `resume` clears the flag. The Worker audits `node.pause` / `node.resume`.
- **As built** (choices approved with the plan; API "Node", PROTO §9 "Pause"):
  - The connector did not handle `model.unload_all` yet (it was planned for 5.1), so a pause would not
    have freed any memory. Built here: `engine/ollama/unload.ts` and `ops/unload-all.ts`. It confirms
    only after `/api/ps` is empty.
  - The hub remembers an owed unload (`unload` in DO storage) until it is confirmed, and asks again
    after a reconnect. Once confirmed it never repeats, so a short disconnect does not unload a model
    the owner loaded while paused.
  - A running request is not cancelled. "Stop it now" is possible later (`inference.cancel` already has
    the reason `paused`).
  - `services/node.ts` maps `/state` and leaves out readings of an earlier connection, as
    `/api/models` does.
  - **Owner, at the next deploy:** rebuild the connector, pause, and check `nvidia-smi`. An old
    connector ignores the unload: `unloadPending` stays true and Ollama frees the memory after 5 min.
- **Tests:** a paused hub rejects with `node_paused`; in-flight work finishes; `unload_all` is sent
  after the drain; the flag survives DO eviction (storage).

### 4.3 Metrics sampling
- **Needs:** 1.5, 3.1.
- **Approach:**
  - A `metricsSample` deadline in the DO deadline map; the alarm writes one `node_metrics` row.
  - Migration `0002_node_metrics`.
  - `GET /api/node/metrics?from&to`.
- **As built (2026-12-20):**
  - A sample holds the **highest** readings of its 5 minutes, not the latest. In a simulated day of
    short bursts the latest reading showed 11 of 62 active samples. The connector reports every 30 s,
    so a burst between two reports can still be missed.
  - No `online` column: a missing row means offline.
  - At most 300 points per answer; SQL groups longer periods (API "Usage & logs").
  - The deadline is set by the first report of each 5 minutes, not by the connection, and is not
    removed on close: the part before a disconnect is saved, then nothing is scheduled.
  - `alarm()` now schedules the next alarm before it runs the handlers, because one of them waits for D1.
  - **Owner, at the next deploy:** `pnpm db:migrate:remote` before `pnpm run deploy`. Without the
    table, samples are skipped and `/api/node/metrics` fails.
- **Tests:** `test/node-metrics.test.ts`: the alarm writes a row and the next report schedules again;
  disconnect, reconnect and a late alarm; the alarm shared with `hello`; a failed write; the query.

### 4.4 Retention cron
- **Needs:** 3.1, 4.3.
- **Approach:** the `scheduled` handler calls `services/retention.ts`. For each table in DM
  Retention, loop `DELETE … WHERE rowid IN (SELECT rowid … WHERE at < ? LIMIT ?)` until fewer rows
  than the limit are deleted or the nightly cap is reached (stays under 50 subrequests). Expired
  sessions are deleted. DO op records older than 24 h are cleaned by the DO itself (5.2).
- **As built (2026-12-20):**
  - Batches of 1,000 and at most 10,000 rows a night (DM Retention has the reason): at most about 15
    queries. Reaching the cap is logged as a warning.
  - Sessions idle for 24 h go too; they no longer work (2.4).
  - One failing table does not stop the others; the run then throws, so Cloudflare shows it as failed.
  - The result is one log line, not an audit entry.
  - **Owner, after the next deploy:** check for `retention.done` in Workers Logs after 03:00 UTC.
- **Tests:** `test/retention.test.ts`: the limit of every table, sessions, the cap and the next night,
  a failing table, untouched tables, and the cron itself via `createScheduledController`.

### 4.5 SPA dashboard
- **Needs:** 4.1–4.3.
- **Approach:**
  - KPI cards (requests today, tokens today, error rate, avg tokens/sec, avg TTFT).
  - Recharts: requests per day, tokens by model, latency.
  - Paused card: "finishing 1 request" (`queue.inFlight`), "freeing memory" (`unloadPending`), "paused".
  - Node card refreshed every 10 s (`refetchInterval`): online/paused, GPU util, VRAM bar,
    temperature, loaded model, queue. Pause/resume toggle with confirm. Show an `expiresAt` more than
    a year ahead as "kept loaded" (`keep_alive -1`, see PROTO §8); any GPU field may be missing.
  - GPU history chart (added with 4.3): GPU use and VRAM from `/api/node/metrics`. Show a gap where an
    item is missing (the PC was offline), not a line through it. Refresh rarely: a point is 5 min.
  - Request log table with filters and "load more" (cursor). Audit log page.
  - From 4.1: send `utcOffset` (`-new Date().getTimezoneOffset()`); show `coldStarts` next to the
    averages; show each key's month usage next to its quota; app names come from `/api/apps`. Refresh
    charts far less often than the node card, because a summary reads every row of its period.
- **Deps:** `recharts` (charts, stack) and `react-is`, which it needs as a peer dependency.
- **Part A as built (2026-12-20)** (two parts, each with its own review):
  - `routes/dashboard/`: `node-card` (with the pause switch), `today`, `charts` (`usage-charts`,
    `gpu-history`); calculations in `lib/dashboard.ts`, queries in `hooks/use-dashboard.ts`. It
    replaces `home.tsx` and its `/health` check.
  - **Refresh:** node card 10 s, today's numbers 60 s, charts only on opening, changing the period or
    "Refresh charts". Polling stops in a hidden tab: it keeps NodeHub awake, and a dashboard visible
    all day would use about 80% of the free Durable Object running time (estimate).
  - **Days** use one fixed `utcOffset`, so from/to are always whole days of 24 h (90 at most).
  - Charts are a script of their own (129 kB compressed) that loads after the cards, with an error
    boundary: if it fails, the pause switch still works. Every chart has the same numbers as a table,
    also for screen readers; Recharts draws nothing in jsdom, so the tests read that table.
  - Colours: `--chart-1` to `--chart-3` in `index.css` are safe for colour-blind people in that order,
    light and dark. Use them in order; check a fourth before adding it.
  - A missing value is "–" or a gap, never 0.
- **Part B as built (2026-12-20):**
  - `routes/logs/`: `/logs` (requests) and `/logs/audit`, one menu item with two tabs. Texts and
    filters in `lib/logs.ts`, queries in `hooks/use-logs.ts`.
  - Filters live in the address (`?days&app&model&status&source`), so reload and back work; values
    that cannot be right are ignored. Another filter is another query, so it starts at the first page.
  - "Refresh" starts again at the newest page: refetching would read every loaded page.
  - The model filter lists the models used in the period (`/api/usage/summary`, cached for a minute),
    so removed ones can be chosen too.
  - An audit action without a text in `ACTIONS` shows as it is stored: add one with each new action.
  - The key table shows "This month" (UTC, like the quota) and "Limit reached" from `monthTokens >= quota`,
    the same rule as `/v1`.
- **Tests:** KPI math from a fixed summary payload; the pause confirm flow; table filter → query
  params.

**Phase 4 acceptance:** ROADMAP Phase 4 checks, including VRAM dropping in `nvidia-smi` after pause.

---

## Phase 5 — Model management

### 5.1 Connector ops
- **Needs:** 1.4.
- **Approach:**
  - A local op FIFO (one op at a time, PROTO §7).
  - Handlers:
    - `model.pull`: stream `/api/pull` progress, throttled to 2 per second.
    - `model.delete`: `DELETE /api/delete`.
    - `model.load` / `model.unload`: `/api/generate` with an empty prompt (`keep_alive`, or 0 to
      unload).
    - `model.unload_all`: done in 4.2.
  - The model name is checked against the SEC §12 regex when the frame is parsed (a bad name closes
    the connection with 4400).
  - Every op ends with exactly one `op.result`.
- **Settled (2026-12-20), as recommended:**
  - `unload_all` stays outside the FIFO and stops loads, so a pause works during a long download.
  - The new inventory goes out before `op.result`, so 5.3 never syncs an old list on "done".
  - New frame `op.cancel`: a wrong, very large download must be stoppable without touching the PC.
- **As built (2026-12-20):** details in PROTO §7.
  - `ops/queue.ts` (FIFO, cancel, results), `ops/progress.ts` (2 per second), `engine/ollama/models.ts`
    (pull, delete, load) and `unload.ts` (one model or all). Shared error texts in `errors.ts`.
  - `model.load` has an optional `numCtx`: Ollama loads a model again when a request wants another
    context length, so a load without the model's own setting would be wasted.
  - Checked with the real Ollama and GPU: load, unload, pause (also during a load), delete, cancel and
    continue a download. Finishing a real download passed on 2026-12-21 (`check:download`, NODE §6).
  - `NodeReporter` ignored a report that was asked for while a list was being read; it now reads once
    more.
- **Tests:** progress throttling; FIFO order; failures and their codes; inventory before each result;
  cancel; pause during a download and during a load; disconnect; silent engine.

### 5.2 Hub ops
- **Needs:** 5.1, 1.5.
- **Approach:**
  - `POST /ops` → 503 if offline. Otherwise create an `opId` (UUIDv7), store
    `op:<id> { kind, target, status: "running", startedAt }`, and send `model.<kind>`.
  - A load carries the model's `numCtx` (5.1), so `POST /ops` needs it. Refuse a load while paused.
  - Cancel (5.1): `POST /ops/:id/cancel` sends `op.cancel`; the op then ends as `failed` with `CANCELLED`.
  - `op.progress` → update the stored progress. `op.result` → `succeeded` / `failed`.
  - `GET /ops/:id`.
  - On disconnect, running ops are marked `failed`.
  - Records older than 24 h are removed on the next alarm (deadline map).
- **Settled (2026-12-20), as recommended:**
  - Progress is kept in memory: storing it would cost about 7,200 writes per hour of download.
  - `GET /ops` lists the last 24 hours, so a reloaded page (or another device) finds a running download.
  - Pause stays as it is (4.2) instead of becoming an op: it works, and an op would add nothing.
  - A load must name `keepAlive` and `numCtx`.
- **As built (2026-12-20):** rules in `hub/ops.ts` (`OpTracker`), wired in `NodeHub`; details in PROTO §9.
  At most 10 open ops; the same request twice gives the same `opId`. The `HubClient` methods come with
  their first caller in 5.3.
- **Tests:** op lifecycle; offline rejection; cancel; disconnect fails running ops; 24 h cleanup; asked
  twice; limit; paused; eviction; late answers.

### 5.3 Models API
- **Needs:** 5.2, 3.2.
- **Approach:**
  - `GET /api/ops` lists the last 24 hours (5.2), so a reloaded page finds a running download.
  - A load sends the model's `contextLength` as `numCtx` and the same `keepAlive` as requests.
  - `POST /api/models/pull` (regex-validated name) → 202 `{ opId }`.
  - `DELETE /api/models/:name` → 409 `conflict` if an alias points to it, else 202.
  - `load` / `unload` → 202.
  - `POST /api/ops/:opId/cancel` → 202 (5.1).
  - `PATCH` all settings with zod: `contextLength` and `maxOutputTokens` ranges, `defaultParams`
    schema, `systemPrompt` length.
  - `GET /api/ops/:opId` proxies the DO; on `succeeded` it runs `syncInventory`.
  - Audit `model.pull` / `model.delete`. Model names in paths are URL-decoded.
- **Settled (2026-12-20), as recommended:** `succeeded` in the hub and the API; the limits in API §2; a
  name without a tag gets `:latest`; a check with the real connector and Ollama.
- **As built (2026-12-20):**
  - `services/model-ops.ts` (`ModelOpsService`), `ModelService.update` for all settings.
  - Delete, load and unload sync the table first, so they never act on an old list. Cancel answers 202:
    the operation ends when the PC says so.
  - Audit details hold only plain values, so `defaultParams` is stored there as JSON text.
  - Checked with the real Worker, connector and Ollama on a copy of `qwen3:1.7b`: settings, load (2048
    tokens of context as set), unload, cancel of a running load, delete, a download of a model that is
    already complete, and one that does not exist. The first load took 42 s.
  - A real download of new data passed on 2026-12-21 (`check:download`).
- **Tests:** 409 when aliased; settings validation; sync runs after a successful op; offline → 503.

### 5.4 SPA Models page
- **Needs:** 5.3, 3.7.
- **From 5.3:** warn about a long context (4 GB of GPU memory); a cold load can take 40 s; show
  removed models apart from installed ones.
- **Approach:** per ROADMAP 5.4. The pull dialog polls `GET /api/ops/:id` every 1 s until it reaches
  a final state (TanStack Query `refetchInterval` returns `false` when done) and has a Cancel button
  (5.1). The settings drawer uses
  react-hook-form + zod. Delete has a confirm. There is a plain link to the Ollama library (no embed).
- **Settled (2026-12-20), as recommended:**
  - Progress is in an "Activity" section on the page instead of the pull dialog: it covers every
    operation and is there again after a reload or on another device.
  - Dialogs and plain forms as in 3.7, not a drawer with react-hook-form.
  - The page polls `GET /api/ops` every 2 s, only while an operation is open and the tab is visible.
  - `GET /api/models` gets each model's own maximum context length (part B).
  - Two parts: A operations, B settings and the models no longer on the PC.
- **As built, part A (2026-12-20):**
  - `routes/models/{activity,download-dialog,delete-dialog}.tsx`, `hooks/use-model-ops.ts` (polling),
    `lib/ops-api.ts` (calls), `lib/model-ops.ts` (texts and rules, pure).
  - When an operation ends, the list of models is read again, which also syncs the table (5.3).
  - The oldest open operation is shown as running and the others as "Waiting": the PC works in order.
  - The download dialog also takes `ollama run <name>`, which the library's copy button gives.
  - An aliased model: the page explains it without asking the server, which would answer 409.
  - Checked in the browser with the real Worker, connector and Ollama, also at 375 px: load (40 s),
    unload, cancel, delete, downloads of a complete and of an unknown model. The progress bar was only
    seen with simulated numbers.
- **As built, part B (2026-12-20):**
  - `routes/models/settings-dialog.tsx` and `lib/model-form.ts` (the rules, pure). It sends only what
    changed. `defaultParams` always goes as a whole, because the server replaces it as a whole.
  - An empty temperature, top P or seed means the engine's own default. A comma is read as a decimal
    point. Thinking is only offered when the model can, or when the PC does not say.
  - The form checks the model's own context limit before saving. Above 8,192 tokens it warns about the
    GPU memory.
  - The row is updated from the answer of `PATCH`: reading the list again would sync with the PC.
  - `routes/models/removed-models.tsx`: models no longer on the PC, with "Download again". Their
    settings are kept but can only be changed once the model is back.
  - The system prompt is stored now and used by the Chat page (6.2).
  - The audit page names the model operations (`model.pull` and so on).
- **Tests:** progress polling stops at a final state; aliased models cannot be deleted; form limits
  match the server's; only changed settings are sent.

**Phase 5 acceptance:** pull → expose → alias → call through `/v1`, without touching the PC.
Checked locally on 2026-12-20 with the real Worker, connector and Ollama: the saved context length was
used, and the first answer took 70 s because the model had to be loaded. The download was of a model
whose data was already on the PC; new data is the owner's download check (ROADMAP).

---

## Phase 6 — Chat UI

### 6.1 Schema
- **Needs:** 3.1.
- **Approach:** `presets`, `conversations`, `messages` per DM (`ON DELETE CASCADE`,
  `messages(conversation_id, id)` and `conversations(updated_at)` indexes).
- **Settled (2026-12-21), as recommended:**
  - Deleting a preset keeps its chats, without a preset (`ON DELETE SET NULL`).
  - `messages.truncated` is stored, so "context truncated" is still there after a reload.
  - No `conversations.archived_at`: nothing can archive a chat; pin and delete cover it.
- **As built (2026-12-21):** migration `0003_chat.sql` (new tables only). Models and request logs are
  plain references without a foreign key. D1 takes at most 100 values per statement, so 6.3 must not
  insert many messages at once.
- **Tests:** migration; defaults; cascade delete; preset deletion; order of messages by the index.

### 6.2 Context builder
- **Needs:** D9.
- **Approach:** `services/context.ts`, a pure function:
  - Input: system prompt candidates (request, preset, model), history, `contextLength`, `maxTokens`.
  - Budget = `contextLength − maxTokens − 256`.
  - The system prompt always goes in, by precedence request > preset > model.
  - Add messages newest first while `ceil(chars / 4)` fits the budget.
  - Return them in chronological order with `truncated`.
- **Settled (2026-12-21), as recommended** (rules in ARCH §5): D9; at least half the context stays for
  the chat; bytes instead of characters, plus 4 tokens per message; partial answers are included,
  empty ones and reasoning are not; a cut chat does not start with an answer.
- **For 6.3:** `buildContext` only sees the history it gets. Read the newest messages, not the whole
  chat, and set `truncated` also when older ones were not read.
- **Tests:** budget math; ordering; truncation flag; precedence; an empty history; the D9 case.

### 6.3 Chat service/routes
- **Needs:** 6.1, 6.2, 3.6; D8.
- **Approach:** conversation CRUD per API (delete is hard and cascades).
  - **Send message:**
    1. Validate (≤ 32,000 chars).
    2. Load the conversation, preset and model in one batch.
    3. Insert the user message.
    4. Build the context and enqueue with priority `interactive`, output format `chat`, and a
       `record` that names the conversation and the new assistant message id.
    5. The hub encodes the SPA SSE format (API: `start` with `messageId`/`truncated`, `delta` for content
       or reasoning, `done` with `tokensPerSec`, or `error`).
    6. On done, cancel or error, the hub inserts the assistant message with its status and logs
       usage (`source=chat`) in one batch.
  - **Regenerate:** delete the last assistant message and re-run.
  - **Edit-last:** replace the last user message, delete later messages, re-run.
  - With `chat` in place, check whether the hub's tests can use it instead of `events`, and drop
    `events` if so (only tests use it since 3.8).
  - **Title:** after the first assistant reply, per D8 (`source=system`, `max_tokens: 16`, failures
    ignored).
- **Settled (2026-12-21), as recommended:**
  - Regenerate keeps the old answer until the new one has some text, then the hub replaces it.
  - Edit-last changes the chat only once the hub has accepted the request.
  - D8: the first words of the message are the title at once; after the first answer the hub asks the
    same model (with the same `num_ctx`, or Ollama loads it again). A title the owner typed stays.
  - Only exposed models. Search on the server, as a POST: Cloudflare logs addresses.
  - A chat opens with its newest 200 messages. Pinned chats come with the first page.
- **As built, part A (2026-12-21):**
  - `routes/api/chat.ts`, `services/chat.ts`, `repositories/chat.ts`, `hub/encoders/chat.ts`. `/v1` and the
    chat share `routes/stream.ts` (a client that leaves early) and `withRefusalLog`.
  - Drizzle on D1: a join in a `batch` mixes up columns with the same name, and an object from a left
    join is null when its *first* column is null.
  - The hub's tests keep the `events` format: they check internal codes that `chat` does not show.
- **As built, part B (2026-12-21):**
  - `record.chat.replyTo`: an answer that ends after its message was edited or deleted is dropped.
  - Checked with the real connector and `qwen3:1.7b`: send, regenerate, edit, stop, titles; no model
    reload for a title. In some scripts 16 tokens are only a few letters, partly broken; such a title is
    not used and the first words stay.
  - For 6.5: read the chat again after `done` (message ids, stats) and once more some seconds later
    for the title. Stop a running answer before regenerate or edit.
- **Tests:** the user message is stored before enqueue; the assistant message is stored with the
  correct status for done, cancel and error; regenerate and edit-last change the message list
  correctly; title failure is harmless; SSE golden output.

### 6.4 Presets CRUD and playground
- **Needs:** 6.3.
- **Approach:** presets CRUD (name unique; params schema from DM). `POST /api/playground/chat` uses
  the same SSE format and pipeline as chat, but nothing is persisted except the usage log
  (`source=playground`).
- **Tests:** CRUD; the playground writes no messages but writes one `request_logs` row.
- **Settled (2026-12-21), as recommended:** the preset's model is a suggestion for the page; chats refer
  to the preset (no copy); a preset may name a model that is not there; the playground takes no
  `presetId`; at most 100 presets; no audit entries for presets.
- **As built:** `services/answer.ts` (from `services/chat.ts`) asks the hub for the chat and the
  playground; `routes/api/chat-fields.ts` has their shared limits. For 6.5: choosing a preset also sets
  the chat's `model`.

### 6.5 SPA chat
- **Needs:** 6.3.
- **Approach:**
  - **Streaming:** `fetch` + a small SSE parser over `ReadableStream`; `EventSource` cannot send a
    POST body. Stop = `AbortController`.
  - **Rendering:** `react-markdown` + `remark-gfm` + `rehype-highlight`, **without `rehype-raw`**.
    Custom `a` (`target="_blank" rel="noopener noreferrer nofollow"`); custom `img` renders a link
    instead of loading the image (SEC §9).
  - **UI:**
    - Sidebar: title search on the server (`POST /api/conversations/search`), pin, rename, delete.
    - Messages: copy buttons, collapsible reasoning, per-message stats.
    - Composer: model/preset picker; regenerate and edit-last.
    - States: "context truncated" indicator, offline/paused/queued.
- **Deps:** `react-markdown`, `remark-gfm`, `rehype-highlight` (stack, safe markdown rendering).
- **Tests:** the SSE parser (split chunks, multiple events per chunk); raw HTML in model output is
  rendered as text; images are not loaded; the stop button aborts.
- **Settled (2026-12-21), as recommended:**
  - A new chat is stored when its first message is sent, so there are no empty chats.
  - Leaving a chat stops its answer; the text so far is kept.
  - Offline or paused: Send is off and the text stays in the box. If the PC goes away at that moment,
    the message is stored and gets "Try again".
  - The model or preset is changed for the whole chat, from the next answer on. Choosing a preset also
    chooses its model, if that is available.
  - No temperature or thinking controls: presets have them, and the playground (6.6) gets a panel.
  - Enter sends, Shift+Enter is a new line. With a touch keyboard Enter is a new line.
  - Code gets its colours when the answer is finished.
  - Two parts: A the conversation, B search, pin, rename, delete, presets, the phone layout of the chat
    list and the check with the real connector and Ollama.
- **As built, part A (2026-12-21):**
  - `lib/chat-stream.ts` reads the stream, `hooks/use-chat.ts` holds the answer that is being written,
    `routes/chat/` is the page. The page shows new text at most every 100 ms.
  - The hub stores an answer just after the stream ends, so the page reads the chat again until the
    answer is there (up to about 4 s), and again after 3 and 10 s for a title.
  - Checked in a browser with a scripted PC: with an answer of 8,300 tokens no update took longer than
    0.11 s. Stop shows the stored text after 0.1 s.
  - The chat page is its own script, loaded when it is opened.
- **As built, part B (2026-12-21):**
  - `routes/chat/chat-list.tsx`: a menu per chat (`components/ui/dropdown-menu.tsx`, from `radix-ui`,
    which was there already), and a search 0.3 s after the last key. Deleting the open chat stops its
    answer and opens a new chat.
  - `presets-dialog.tsx`, `pickers.tsx` and `lib/preset-form.ts`: a preset can name a model that is not
    available; choosing it then keeps the chat's model. If the presets cannot be loaded, the chat works.
  - Below 768 px the list opens over the page; its button stays at the top of the screen.
  - The chat page's script is 131 kB compressed now (the menu needs about 20).
  - Checked with the real connector and `qwen3:1.7b`, at desktop and phone size: a preset's instructions
    are followed, 118 tokens/s, a first answer that loads the model (about 90 s), stop (0.3 s, no text
    lost), title, pin, rename, search, delete, paused, offline, and the connector stopping during an
    answer.

### 6.6 SPA playground
- **Needs:** 6.4, 6.5.
- **Approach:** two model pickers and one prompt. Runs A, then B (concurrency is 1, so sequential is
  honest). Params panel; stats per run; reuses the chat message components.
- **Tests:** runs are sequential; stats are shown per run.
- **Settled (2026-12-21), as recommended:**
  - One prompt, not a conversation. The second model can be "None", or the same as the first.
  - Both get the same settings. A preset fills them and the first model; changes here do not change it.
  - Nothing is kept but the log rows. Leaving the page stops the run.
  - Stop ends the current answer and does not ask the second model. After a failure the second is still
    asked, unless the PC is offline or paused.
- **As built (2026-12-21):**
  - `routes/playground.tsx` is the page, `hooks/use-playground.ts` runs one model after the other,
    `lib/playground.ts` has the request and the state of a run. No server change.
  - Shared with chat now: `components/pickers.tsx` (was `routes/chat/`), `components/answer-settings.tsx`
    and `parseAnswerSettings` (from the presets dialog), `nodeNotice` and `usualModel` (`lib/chat.ts`).
    `readChatStream` also returns the numbers of the `done` event.
  - `routes/placeholder.tsx` is gone: every section has its page.
  - Checked with the real connector and `qwen3:1.7b` twice: 74 s to the first word with loading, then
    0.08 s; 14 tokens/s in the run that loaded the model, 121 in the next. Settings, cut-off answers, stop
    and the log rows work, also at phone size. Two different models only with a scripted PC.
  - Ollama itself sometimes pauses 1–6 s before the first words: 4 of about 75 requests, and its own log
    shows it for the two that were looked up.
- **Stop while the model is silent (fixed 2026-12-21, chat and playground):** the hub learned of a stop
  only when it wrote the next token, so during a model load the PC went on and the next request waited.
  Now the hub writes an SSE comment to chat streams every 0.5 s (ARCH §2, API §2), and a stop reaches the
  PC after about 2 s. Keeping the Worker's `signal` listener did not help. This also covers a closed page,
  which a stop endpoint would not. To check once deployed: stop during a model load, then look for the
  "inference cancelled" line in the connector's log.

**Phase 6 acceptance:** ROADMAP Phase 6 checks.

---

## Phase 7 — Hardening and polish

### 7.1 Security checklist + log grep
- **Approach:** go through every item in SEC §14. Add a CI test that captures all log output from
  the test suites and fails if it contains any fixture secret (test password, API key, session
  token, node token, TOTP code) or a marker string planted in test prompts/completions.
- **Settled (2026-12-21), as recommended:** the guard runs in the normal `pnpm test`; a failure names the
  line and the kind of secret, never the value; the `esbuild` finding in a development tool is accepted;
  Dependabot alerts without automatic pull requests; the Git history is searched once, not in CI.
- **As built (2026-12-21):** details in SEC §11, §13 and §14.
  - `packages/protocol/test/log-leaks.ts` has the rules, `test/log-guard.ts` in the Worker and in the
    connector shows it every line. It wraps `console` and also `vi.spyOn(console, …)`, because a test that
    catches the logs would hide them. In the connector a value that only `redact` kept out counts as a
    leak too.
  - About 2,100 lines of 40 kinds in the Worker's tests; nothing leaked, before or after.
  - Vitest hides logs in its short output for automated runs, so searching the printed output of the
    tests would have found nothing and looked fine.

### 7.2 Backup
- **Settled (2026-12-21), as recommended:** `pnpm db:backup` in TypeScript, so that it runs in PowerShell;
  sessions left out; weekly by hand; no automatic deletion; files not encrypted.
- **As built (2026-12-21):** `apps/worker/scripts/` (`db-backup.ts`, `backup.ts`, `backup-sql.ts`); restore
  steps in DM "Backups".
  - Changed from the plan: rows are read with `SELECT`, not taken from `wrangler d1 export`. The export
    cannot be restored when a message is over 100 KB, and the local version of it changes a written `\n`
    into a line break. Reading also does not block the site.
  - The tests make a backup of a local D1 and restore it into an empty one (`contract/db-backup.test.ts`).
  - One real backup was restored into a temporary cloud database and compared; the database was deleted.

### 7.3 Error pages, empty states, accessibility
- **Approach:** a route error boundary and a 404 page; an empty state for every list; keyboard
  navigation and visible focus on all interactive parts; contrast check of the theme; labels on
  icon-only buttons.
- **Settled (2026-12-21), as recommended:** `axe-core` as a test-only package; darker borders on input
  fields and switches; chart colours stay (they were chosen for colour blindness, and every chart has
  labels and a table); no dark mode; a chat's title does not go into the browser tab's title.
- **As built (2026-12-21):** the rules for new pages are in ARCH "SPA routes".
  - Closing any dialog used to lose the keyboard focus: Radix gives it back only to its own trigger
    buttons, which our dialogs do not have. `hooks/use-return-focus.ts` does it now.
  - `test/a11y.test.tsx` runs axe on every page with data, without data and with a failing server, and on
    the dialogs. axe cannot see colours in jsdom, so `test/contrast.test.ts` calculates them from
    `index.css`. A new page or dialog goes into the lists of the first file.
  - Also checked in a real browser with fake data: axe with colours and click sizes at 1000 and 320 px,
    and the pages, a menu and two dialogs with the keyboard. Not tried with a real screen reader.
  - axe's one remaining remark: on a phone the log tables scroll sideways without a control inside.
    Chrome lets the keyboard scroll such a box by itself (checked).

### 7.4 CI deploy job
- **Needs:** owner creates the scoped token and the settings on GitHub (ARCH §8).
- **Approach:** a `deploy` job on `main` with `environment: production` (required reviewers =
  manual approval). Steps: build, `wrangler d1 migrations apply llm-hub --remote`, `wrangler deploy`.
  The token is scoped to Workers Scripts and D1 for this account (SEC §13).
- **Settled (2026-12-21), as recommended:** no environment. GitHub has required reviewers only for public
  repositories on the Free, Pro and Team plans, so a separate workflow with a button takes its place.
- **As built (2026-12-21):** `deploy.yml`; how to use it and set it up in ARCH §8.
  - `ci.yml` can be called by it, so the checks are the same ones.
  - `pnpm check:live` (`apps/worker/scripts/live.ts`) replaces the check by hand of SEC §14. After a
    deployment it also compares the page with the built one, so the old version does not pass.
  - The steps were tried locally with a stand-in for `pnpm`, then once on GitHub with the narrow token. A run that
    applies a migration was not tried.

### 7.5 README
- **Approach:** an architecture diagram (from ARCH §1), screenshots, cloud and node setup, a summary
  of design decisions linking to DECISIONS, and "what I'd do on AWS" (ARCH §9).
- **Settled (2026-12-21), as recommended:** no license for now. Without one, a public repository can be
  read but not reused.
- **As built (2026-12-21):**
  - The pictures in `docs/images/` are the built app with made-up data (1100 px wide, scale 1.5, headless
    Edge). Take new ones when a page looks clearly different.
  - The local steps were followed in a fresh clone, up to setting up the authenticator app.
  - **Not tried from start to finish:** the cloud steps and the PC steps.

### 7.6 Load test
- **Approach:** a Node script against the deployed URL with a test key: 50 sequential requests, then
  10 concurrent. Expected with concurrency 1 and max queue 8: 1 in flight, 8 queued, at least 1
  `queue_full`. Then check request counts and D1 reads/writes in the Cloudflare dashboard and record
  them in the README.
- **As built (2026-12-21):** `pnpm load:test` (`apps/worker/scripts/load.ts`, ARCH §3 "Load test"), without
  the SDK, so that nothing is repeated in the background. Its test also checks that each of the 62
  requests is logged once.
- **Run against a deployed Worker (2026-12-21, `qwen3:1.7b`):** as designed. 50 of 50 answered (first word 0.64 s typical, 1.59 s
  slowest), 9 of 10 at once, 1 `queue_full`, and a normal answer right after. Every request is in
  `request_logs` once.
  - D1: about 8 rows written for each answer, so the daily limit is some 12,000 answers away.
  - The first question took 74 s and the first of the ten 25 s, although the model was loaded by then. The
    others took 1.7 s of model time each. The cause is on the PC, see LOCAL_NODE §4 "Slow first answers".

---

## Phase 8 — Optional: cloud model providers (only if the owner asks)

- **8.1** An `InferenceProvider` port in `services/ports.ts`. `LocalNodeProvider` wraps the current
  hub path. `OpenAICompatibleProvider` is `fetch`-based, maps the OpenAI stream back to `HubEvent`s,
  and uses official API keys only (ADR-010). That mapping must not run in the Worker (CPU, ADR-015):
  run it in a DO.
- **8.2** A `models.provider` column via a migration; provider credentials as Worker secrets; the
  Models page shows the provider; aliases may target cloud models.
- **8.3** An optional per-alias fallback when the node is offline or paused. The `request_logs` row
  records `provider`.
- Add a new ADR before starting, and check provider free-tier terms at that time.
