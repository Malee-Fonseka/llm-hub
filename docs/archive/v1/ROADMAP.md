> **ARCHIVED: version 1** (phases 0–7, finished 2026-12-21). A frozen copy, kept for history. **Do not follow it
> and do not update it.** What counts now: [docs/README.md](../../README.md).

# Roadmap

Work top to bottom, one task at a time (see CLAUDE.md "How to work"). Each phase ends in a deployed,
usable state. Tick tasks as they are completed. The approach for each task, open decisions and
owner-only actions are in `BACKLOG.md`.

**Definition of done (every task):** plan approved → code + tests → `pnpm typecheck && pnpm lint &&
pnpm test` green → docs updated if behavior changed → task ticked.

---

## Phase 0 — Foundation and spikes

Goal: repo skeleton, CI, and proof that the three risky assumptions hold.

- [x] **0.1 Monorepo scaffold.** pnpm workspaces (`apps/worker`, `apps/web`, `apps/connector`,
      `packages/protocol`), shared `tsconfig.base.json` (strict flags from CLAUDE.md), ESLint
      (typescript-eslint strict), Prettier, Vitest config per package, root scripts from CLAUDE.md
      (stubs allowed), `.gitignore` (incl. `.dev.vars`, `.env`), `.nvmrc`.
- [x] **0.2 CI.** GitHub Actions on push/PR: pnpm install (cached), typecheck, lint, test, `pnpm audit --prod`.
- [x] **0.3 Worker skeleton.** `wrangler.jsonc` with `compatibility_date`, D1 binding `DB`, DO binding
      `NODE_HUB` (class `NodeHub`, SQLite-backed migration `new_sqlite_classes`), assets
      (`directory` = web build output, `not_found_handling: "single-page-application"`,
      `run_worker_first: ["/api/*", "/v1/*", "/node/*", "/health"]`), daily cron trigger.
      Hono app with request-id, error handler, security headers, `GET /health`. Env validated with zod.
- [x] **0.4 Web skeleton.** Vite + React + TS + Tailwind + shadcn/ui + React Router + TanStack Query.
      One placeholder page. `_headers` file with the CSP from SECURITY.md. Vite dev proxy to 8787.
- [x] **0.5 Spike A — stream bridge + cancellation.** Throwaway branch: Worker route → DO `/enqueue`
      → DO sends frames to a test WS client (Node script) that streams 200 fake deltas with 20 ms
      gaps; Worker re-emits as SSE. Verify: (1) tokens arrive incrementally at `curl -N`;
      (2) killing curl triggers `inference.cancel` at the client within 1 s; (3) the DO hibernates
      when idle while the socket stays connected (auto-response ping/pong keeps working).
      Write findings + any design changes into DECISIONS.md.
- [x] **0.6 Spike B — password hashing CPU.** Deploy a temporary route that hashes with PBKDF2 at
      10k/25k/50k/100k iterations; read CPU time from Workers Logs. Pick the iteration count
      (SECURITY.md §2) and record it as an ADR-009 addendum. Remove the route.
- [x] **0.7 Spike C — GPU in Docker.** On the PC: Ollama container uses the GPU (`ollama ps` shows
      100% GPU for a 1.7B model); a container with `capabilities: [gpu, utility]` can run `nvidia-smi`.
- [x] **0.8 First deploy.** `pnpm run deploy`; SPA placeholder and `/health` served from `*.workers.dev`.

**Exit:** CI green; spikes documented; skeleton deployed.

---

## Phase 1 — Node link and inference path

Goal: a request in the cloud is answered by the GPU on the PC, end to end, with streaming,
cancellation and offline handling. Temporarily protected by `DEV_TOKEN`.

- [x] **1.1 `packages/protocol`.** zod schemas + types for the envelope, every frame in
      CONNECTOR_PROTOCOL.md §5, `HubEvent`, `InternalCode`, close codes, and the `/enqueue` body.
      Round-trip tests (valid samples parse; invalid samples fail with useful paths).
- [x] **1.2 Connector core.** Config (zod; `HUB_URL` must be `wss://` except local hosts), structured logging (pino), WS client with backoff/jitter,
      `hello`, ping every 20 s + pong watchdog, close-code handling, graceful shutdown (SIGTERM aborts
      in-flight work and closes with 1000). Tests against a fake hub WS server.
- [x] **1.3 OllamaAdapter — chat.** `EngineAdapter` interface; `/api/chat` streaming with
      AbortController; NDJSON line parsing that tolerates chunk boundaries; ns→ms timings; error
      mapping (§6). Delta coalescing ≤ 50 ms. Tests with a fake Ollama HTTP server (incl. mid-stream
      abort and malformed lines).
- [x] **1.4 Connector metrics + inventory.** `nvidia-smi` parser (handles `[N/A]`), `/api/ps`,
      `/api/tags` + `/api/show` with digest cache; `node.metrics` every 30 s; `node.inventory` after hello.
- [x] **1.5 NodeHub DO — connection.** HTTPS-only middleware on `/api`, `/v1`, `/node` (403
      `https_required`, local hosts exempt); Worker `/node/connect` token check → DO accepts with tag,
      replaces existing connector (4000), auto-response ping/pong, `hello` timeout (alarm), stores
      `nodeInfo`/`inventory`/`metrics`, presence computed on read, `GET /state`. Audit events
      `node.connected` / `node.disconnected` written by the Worker on connect and by the DO on close.
- [x] **1.6 NodeHub DO — inference.** `/enqueue` with priority queue, concurrency 1, max queue 8,
      queue timeout, first-token/idle/max-duration timers, output formats encoded in the hub (ADR-015;
      `events` first), `inference.cancel` on body cancel and on disconnect before the first byte, fail all in-flight on socket close (`NODE_DISCONNECTED`), late-frame ignore.
      Tests in `@cloudflare/vitest-plugin` with a scripted fake connector.
- [x] **1.7 Dev route.** `POST /dev/chat` (Bearer `DEV_TOKEN`) → enqueue → SSE of raw `HubEvent`s.
      Add `"/dev/*"` to `run_worker_first` (remove it again in 3.8).
- [x] **1.8 Node compose.** `infra/node/docker-compose.yml`, connector `Dockerfile`, `.env.example`
      per LOCAL_NODE.md.

**Acceptance:** from any network, `curl -N` against the deployed `/dev/chat` streams tokens produced
on the PC; Ctrl-C stops GPU generation within ~1 s; with the connector stopped the route returns 503
`NODE_OFFLINE` in < 1 s; restarting the connector reconnects automatically.

---

## Phase 2 — Admin authentication and app shell

- [x] **2.1 Schema + migrations:** `admin_user`, `recovery_codes`, `sessions`, `login_attempts`, `audit_log`.
- [x] **2.2 Crypto adapter:** random, SHA-256, HMAC, PBKDF2 (iterations from Spike B), AES-GCM,
      `timingSafeEqual`, TOTP (RFC 6238) — unit-tested against RFC test vectors.
- [x] **2.3 `scripts/admin-create.ts`** (`--local` / `--remote`), password generator option.
- [x] **2.4 Auth service + routes:** login, TOTP enroll/confirm/verify, recovery codes, logout, me,
      password change, revoke other sessions; two-stage sessions with token rotation; lockout; audit.
- [x] **2.5 Middleware:** session auth (`mfa_passed` gating), CSRF (Origin + content-type),
      `Cache-Control: no-store` on `/api`.
- [x] **2.6 SPA:** login, TOTP enrollment (QR from `otpauthUrl`, client-side QR lib), TOTP prompt,
      recovery codes display (once), authenticated layout with nav (Dashboard, Apps, Models, Chat,
      Playground, Settings), route guards, settings page (password, sessions).

**Acceptance:** only the owner (password + TOTP) can reach any `/api` route; lockout, expiry, CSRF and
fixation tests pass; security checklist items for auth ticked.

---

## Phase 3 — Applications, API keys, public `/v1` API, usage logging

- [x] **3.1 Schema:** `applications`, `api_keys`, `key_usage_monthly`, `models`, `model_aliases`,
      `request_logs`.
- [x] **3.2 Inventory sync:** Worker upserts `models` from hub inventory on `GET /api/models` and after
      ops (preserving owner settings). Minimal models API: list, `PATCH exposed`, aliases CRUD.
- [x] **3.3 Apps + keys services/routes** per API.md (create returns plaintext once; revoke; archive).
- [x] **3.4 API key middleware** per SECURITY.md §5 (identical 401s, throttled `last_used_at`).
- [x] **3.5 `/v1/models` and `/v1/chat/completions`:** request schema (supported/rejected fields),
      alias resolution, allowlist, quota check, max-token cap, per-key RPM passed to hub, OpenAI JSON
      and SSE encoders (incl. `include_usage`, error-after-start event), error mapping table.
- [x] **3.6 Usage logging** by the hub when a request ends (ADR-015; by the Worker if never accepted): `request_logs` row + `key_usage_monthly` upsert, for
      success, error and cancel.
- [x] **3.7 SPA:** Applications list/detail, create key dialog (copy-once UX with warning), revoke,
      edit limits/allowlist; Models page (minimal: exposed toggle, aliases).
- [x] **3.8 Remove `/dev/chat` and `DEV_TOKEN`.**
- [x] **3.9 Contract test:** run the official OpenAI Node SDK against `wrangler dev` (stream and
      non-stream) in CI using a fake connector.

**Acceptance:** OpenAI Python/Node SDKs work against the deployed URL with a key (stream + non-stream);
revoked/expired keys → 401; disallowed model → 403; RPM and quota enforced; every request with a
valid body produces a `request_logs` row (refusals: at most 10 per key and minute, task 3.6).

---

## Phase 4 — Dashboard

- [x] **4.1 Usage service/routes:** `/api/usage/summary` (groupBy day/model/app; SQL aggregates with
      indexes; range ≤ 90 days), `/api/usage/requests` (filters, cursor), `/api/audit` (cursor).
- [x] **4.2 Node routes:** `GET /api/node`, pause/resume (DO storage, `model.unload_all` on pause, audit).
- [x] **4.3 Metrics sampling:** DO alarm every 5 min while connected → `node_metrics`; `GET /api/node/metrics`.
- [x] **4.4 Retention cron** per DATA_MODEL.md (batched deletes).
- [x] **4.5 SPA dashboard:** KPI cards (requests today, tokens today, error rate, avg tokens/sec,
      avg TTFT); charts (requests/day, tokens by model, latency); node card (online/paused, GPU util,
      VRAM bar, temperature, loaded model, queue) refreshed every 10 s; pause/resume toggle with
      confirm; GPU history chart (use and memory, from 4.3); request log table with filters; audit log
      page.

**Acceptance:** dashboard reflects live node state within 10–30 s; charts match `request_logs`;
pausing unloads models (VRAM drops in `nvidia-smi`) and rejects new requests with `node_paused`.

---

## Phase 5 — Model management

- [x] **5.1 Connector ops:** pull (progress throttled to 2/s), delete, load, unload (`unload_all` is done, 4.2); local
      op FIFO; cancel; model-name validation; `node.inventory` with each op.
- [x] **5.2 Hub ops:** `/ops` (start, list), `/ops/:id`, op records in DO storage (24 h), relay `op.*` frames,
      reject when offline, cancel.
- [x] **5.3 Models API:** pull, cancel, delete (409 if aliased), load, unload, `PATCH` all settings, op polling.
- [x] **5.4 SPA Models page:** installed list (size, quantization, family, capabilities, loaded/VRAM,
      exposed toggle), settings dialog (display name, context length, max output tokens, default
      params, system prompt), aliases editor, "Pull model" dialog with live progress, delete with
      confirm, load/unload buttons. Link to the Ollama library for model names.

- [x] **Before deploying Phase 5 (owner):** the download check with the real Ollama, on a stable
      connection: `pnpm --filter @llm-hub/connector check:download` (LOCAL_NODE.md §6).
- [x] **With the Phase 5 deployment:** rebuild the connector on the PC (LOCAL_NODE.md §2). An
      older one ignores the model operations, so they would stay on "running" until it disconnects.

**Acceptance:** owner can pull a new model from the dashboard, watch progress, expose it, alias it,
and call it through `/v1` without touching the PC.

---

## Phase 6 — Chat UI

- [x] **6.1 Schema:** `presets`, `conversations`, `messages`.
- [x] **6.2 Context builder** (pure function per ARCHITECTURE §5) with unit tests (budget, ordering,
      truncation flag, system prompt precedence: request > preset > model default).
- [x] **6.3 Chat service/routes:** create/list/get/update/delete conversations; send message (SSE per
      API.md), regenerate, edit-last; persist user message before enqueue and assistant message on
      done/cancel/error (status recorded); `source=chat` usage logs; async title generation.
- [x] **6.4 Presets CRUD** and playground endpoint (`source=playground`, not persisted).
- [x] **6.5 SPA chat:** sidebar (search by title, pin, rename, delete), message list with markdown + code
      highlighting + copy buttons, collapsible "reasoning" block, model/preset picker, stop button
      (AbortController), regenerate, edit last message, "context truncated" indicator, per-message
      stats (tokens, tokens/sec), friendly states for offline/paused/queued.
- [x] **6.6 SPA playground:** two-model side-by-side compare on the same prompt (requests run one
      after the other because concurrency is 1), params panel, stats per run.

**Acceptance:** chat feels like a minimal ChatGPT: streaming, stop, regenerate, history persists
across devices; long chats keep working (truncation) without errors.

---

## Phase 7 — Hardening and polish

- [x] **7.1** Security checklist (SECURITY.md §14) fully green; log-content grep test in CI.
- [x] **7.2** `pnpm db:backup`; document restore (DATA_MODEL "Backups").
- [x] **7.3** Error pages and empty states in the SPA; accessibility pass (keyboard, focus, contrast).
- [x] **7.4** CI deploy job on `main` (manual approval) using a scoped `CLOUDFLARE_API_TOKEN`;
      migrations applied before deploy.
- [x] **7.5** README: architecture diagram, screenshots, setup for cloud + node, design decisions
      summary (link to DECISIONS.md), "what I'd do on AWS" section (ARCHITECTURE §9).
- [x] **7.6** Small load test (e.g. 50 sequential requests + 10 concurrent) to confirm queue behavior
      and free-tier usage stay sane.

---

## Phase 8 — Optional: cloud model providers

Only if the owner asks. Official API keys only (ADR-010).

- [ ] **8.1** `InferenceProvider` port in the Worker; `LocalNodeProvider` (current path) and
      `OpenAICompatibleProvider` (Groq / Gemini OpenAI-compatible endpoint / OpenRouter).
- [ ] **8.2** `models.provider` column + provider credentials as Worker secrets; models page shows
      provider; aliases may target cloud models.
- [ ] **8.3** Optional per-alias fallback: if the node is offline/paused, route to a configured cloud
      model; logged with `provider`.

---

## Later / parked (not planned)

Agents and tool calling · RAG/embeddings · vision models · custom domain + Cloudflare Access in front
of the SPA · multiple nodes · migration to AWS (see ARCHITECTURE §9).
