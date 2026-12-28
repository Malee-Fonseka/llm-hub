# llm-hub — instructions for Claude Code

> For the AI assistant that works on this project. People start with [README.md](README.md) and
> [CONTRIBUTING.md](CONTRIBUTING.md); "Code standards" and "Testing rules" below count for them too.

## What this project is

A platform that lets a person use small LLMs running on their own PC from anywhere, through a web app and an
OpenAI-compatible API.

- **Cloud (today: Cloudflare Workers Free plan):** one Worker serves the React SPA, the admin API, and the
  public `/v1` API. A Durable Object (`NodeHub`) holds a WebSocket to the PC. D1 stores data.
- **PC (the "node"):** Ollama runs models on the GPU. A small **connector** service opens an outbound WebSocket to
  the `NodeHub` and executes inference / model operations.

**Version 1** (phases 0–7) was an app for one user on Cloudflare. It is finished.
**Version 2** (phases 9–14) turns it into a **product that others deploy for themselves**: a smaller web
app, a public repository, a local dashboard on the PC, and a second way to deploy, one container for AWS, Azure and
GCP next to Cloudflare. An installation is deployed from its owner's private copy, never from here (ADR-018, ADR-023).

**Development is on hold since 2026-12-28.** Phases 9–12 are built, except 9.1. The container (13) lacks its security audit (13.9), and
phase 14 has not started. Do not start a roadmap task before the maintainer says that work goes on.

**Constraints:**
- One user (admin) and one PC per installation.
- The Cloudflare path stays free of charge ($0). Never create or use anything that can cost money without asking.
- Nothing may assume a certain person, account, address, PC or graphics card. A card with 4 GB is only what
  llm-hub is tested with. Development may happen on the same PC: do not fill its graphics memory or disk.
- **Everybody can read this repository.** No personal data, account ids, real addresses or tokens in any file, commit
  message or picture, and nothing about a certain person's computer, place or installation: write what is true for the
  product, not who tried it where. What concerns one installation, and open security findings, are told to the
  maintainer, not written into files.

## Read before working

| Doc | Purpose |
|---|---|
| `docs/README.md` | Which document for what, what wins when documents disagree, rules for writing. |
| `docs/ROADMAP.md` | What was built, what is left with approach and open decisions. **Work from this.** |
| `docs/explanation/decisions.md` | Decisions (ADRs) and why. Read its status table first: some are superseded. |
| `docs/reference/architecture.md` | Today: components, request flows, failure modes, deployment, the container path. |
| `docs/reference/data-model.md` | Today: tables, indexes, retention, hub storage, backups. |
| `docs/reference/api.md` | Today: public `/v1`, admin `/api`, node endpoint, local server, error formats. |
| `docs/reference/connector-protocol.md` | Today: WebSocket protocol between hub and connector. |
| `docs/reference/security.md` | Today: threat model, auth, sessions, API keys, secrets, headers, logging policy. |
| `docs/reference/configuration.md` | Today: every setting and fixed limit. |
| `docs/guides/`, `docs/tutorial/` | Today: steps for owners: deploy, connect the PC, operate, first try. |
| `docs/explanation/design.md` | The design in short, and its limits. |
| `docs/ideas/` | Background of version 2. Not tasks. |
| `docs/archive/` | Older documentation. **Not rules.** Open it only to look up how something was built ("task 3.6", "13.4", "BACKLOG D6"). |

**Names.** This file and comments in the code say ARCHITECTURE §3, SECURITY §8, DATA_MODEL and so on. They mean the files in
`docs/reference/`, with the same section numbers. The full table is in `docs/README.md`. Keep those numbers when you edit.

### When documents disagree

The maintainer's words → the ADR with the highest number → ROADMAP → the documents marked "Today" → ideas.
The archive never counts. Its files turn up in searches: check the path before you follow a hit.

**Do not stop because a "Today" document or a code comment describes something else than the task wants.** The task
changes it: do the task and update the document in the same change. The same goes for an open decision that has a
default in the ROADMAP, and for an ADR marked "Proposed": use it, and name it in the plan.

**Stop and ask** when:
- a decision is marked "Open: the maintainer has to choose", or no ADR or roadmap entry covers it;
- it costs money, publishes something, cannot be undone, or touches a real installation;
- it would weaken a security rule, or break an accepted ADR that no newer one replaces.

## How to work

1. Work **phase by phase, one task at a time**, in the order given in `docs/ROADMAP.md` ("What is left").
2. **Before writing code for a task, present an implementation plan and wait for approval.** The plan
   covers: files to add/change, approach and key design choices, schema or protocol changes, tests
   to write, and risks/open questions. (Explain the implementation before code.)
3. After implementing: run `pnpm typecheck && pnpm lint && pnpm test`, tick the task in
   `docs/ROADMAP.md`, update the status tables there and in the README, and give a short summary of what changed and anything deferred.
4. To change a settled decision, propose a new ADR in `docs/explanation/decisions.md` first.
5. Keep docs current: when an endpoint, table, protocol message or command changes, update the doc
   in the same change. Documents about today describe only what is built. How to write them, and what the status words
   mean: `docs/README.md`. Do not run a formatter on `docs/`, `README.md` or this file.
6. **Do not commit, push or tag.** Leave the changes in the working tree and suggest a commit message in
   Conventional Commits style (`feat(worker): …`, `fix(connector): …`). The maintainer reviews and commits.

## Stack (settled — see ADRs)

What the container path adds (Node server, SQLite file, Caddy) is built and described in ARCHITECTURE §9 and `docs/guides/deploy-container.md`; no cloud has been tried yet.

| Area | Choice |
|---|---|
| Language | TypeScript everywhere (`strict`), pnpm workspaces monorepo |
| Cloud runtime | Cloudflare Workers (Free plan) + Durable Objects (SQLite-backed) + D1 + Workers Static Assets |
| API framework | Hono, request validation with zod (`@hono/zod-validator`) |
| DB access | Drizzle ORM (`drizzle-orm/d1`), migrations generated by drizzle-kit, applied with `wrangler d1 migrations apply` |
| Frontend | React + Vite + TypeScript, React Router, TanStack Query, Tailwind CSS, shadcn/ui, Recharts, react-markdown (+ remark-gfm, rehype-highlight) |
| Connector | Node.js (current LTS), `ws` WebSocket client, zod, pino logger; runs in Docker on the PC |
| Engine | Ollama (Docker, NVIDIA GPU by default), accessed only by the connector |
| Shared code | `packages/protocol`: zod schemas + types for WS frames, normalized inference events, error codes |
| IDs / time | UUIDv7 strings (`uuid` package); timestamps as UTC epoch **milliseconds** (integers) |
| Tests | Vitest; `@cloudflare/vitest-plugin` for Worker/DO/D1 tests (the renamed `vitest-pool-workers`) |
| CI | GitHub Actions: install, typecheck, lint, test, build; private copies update and deploy with the buttons of the Update and Deploy workflows (ARCHITECTURE §8) |

## Repository layout (target)

```
llm-hub/
├─ README.md, CONTRIBUTING.md, LICENSE
├─ CLAUDE.md
├─ docs/                       # README.md says which document counts; tutorial/, guides/, reference/, explanation/, ideas/, archive/
├─ apps/
│  ├─ worker/                 # Cloudflare Worker: /v1, /api, /node, /health + NodeHub DO + serves SPA
│  │  ├─ src/
│  │  │  ├─ index.ts          # Cloudflare's entry; exports NodeHub class
│  │  │  ├─ build-app.ts      # Hono app, the same on every platform; app.ts is Cloudflare's version
│  │  │  ├─ routes/           # v1.ts, api/*.ts, node.ts, health.ts  (HTTP only: parse, call service, serialize)
│  │  │  ├─ middleware/       # request-id, errors, security-headers, session-auth, apikey-auth, csrf
│  │  │  ├─ services/         # business logic; depends on ports, not on Hono/Cloudflare
│  │  │  ├─ repositories/     # Drizzle queries per aggregate
│  │  │  ├─ adapters/         # hub client (DO stub), crypto, clock, id
│  │  │  ├─ hub/              # hub.ts (logic), platform.ts (what it needs), NodeHub.ts (DO around it), queue, presence, op tracking
│  │  │  ├─ openai/           # /v1 request schemas, SSE encoder, normalized→OpenAI mapping
│  │  │  └─ db/schema.ts
│  │  ├─ migrations/
│  │  ├─ test/                 # Runs inside the Workers runtime
│  │  ├─ contract/             # Tests in Node: a running llm-hub from outside (both paths), database backup
│  │  └─ wrangler.jsonc
│  ├─ server/                 # The container path: only what differs from Cloudflare; the rest comes from worker/
│  │  ├─ src/                 # main.ts, server.ts (start and stop), settings, visitor, web app files, daily cleanup
│  │  ├─ src/commands/        # admin-create, backup, restore: run with the same program
│  │  ├─ src/db/              # SQLite file: adapter for Drizzle, migrations, opening
│  │  ├─ src/hub/             # The hub on Node: connections, storage, WebSocket upgrade
│  │  └─ test/                # shared/ lets the Worker's tests run on Node and SQLite (vitest.shared.config.ts), contract/ starts the program for contract/ of the Worker, image/ tests the image with Caddy
│  ├─ web/                    # React SPA; build output is the Worker's assets directory
│  └─ connector/              # Node service on the PC; page/ is the local dashboard it serves
├─ packages/
│  └─ protocol/
├─ infra/node/                # docker-compose.yml + .env.example for Ollama + connector
├─ infra/server/              # docker-compose.yml, Caddyfile + .env.example for the container path
├─ scripts/                   # todo.mjs (admin-create.ts, db-backup.ts, check-live.ts, load-test.ts live in apps/worker/scripts/)
└─ .github/                   # workflows/ (ci.yml, deploy.yml, update.yml), SECURITY.md: how to report a problem
```

## Commands (keep this list accurate)

| Command | Does |
|---|---|
| `pnpm dev` | Worker (`wrangler dev`, local D1 + DO) and Vite dev server together |
| `pnpm dev:connector` | Connector against local `wrangler dev` and local Ollama (`tsx watch`, settings in `apps/connector/.env`) |
| `pnpm --filter @llm-hub/connector check:download` | Download check with the real Ollama, about 270 MB (`docs/guides/connect-pc.md` §7) |
| `pnpm build` | Build protocol, web (into worker assets), worker, connector, server |
| `pnpm --filter @llm-hub/server start` | Start the built container server on this machine; settings in `docs/reference/configuration.md` §2, or in `apps/server/.env`. With `admin-create`, `backup` or `restore <file>` after it: its commands |
| `pnpm --filter @llm-hub/server test:image` | Build the image and test it with Caddy, under its own names and ports; needs Docker (ARCHITECTURE §9) |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` | Quality gates (all must pass) |
| `pnpm db:generate` | drizzle-kit: generate SQL migration from `schema.ts` |
| `pnpm db:migrate:local` / `pnpm db:migrate:remote` | Apply migrations to local / deployed D1 |
| `pnpm admin:create --local` / `--remote` | Create the single admin user (prompts for username and password, or generates one; `--remote` asks for `yes`) |
| `pnpm db:backup --remote` / `--local` | Save the database to `backups/`, checked and restorable (DATA_MODEL "Backups") |
| `pnpm check:live <address>` | Look at the deployed site from outside: headers, closed API, https only (SECURITY §14) |
| `pnpm load:test <address> [model] [--parallel <n>]` | 64 to 87 questions through the deployed `/v1`, to check the queue and measure the speed; asks for an API key (`docs/guides/operate.md`) |
| `pnpm run deploy` | Build + `wrangler deploy`; the usual way is the Deploy workflow of a private copy (always with `run`: bare `pnpm deploy` is pnpm's own built-in command) |

Commands whose roadmap task is not done yet are placeholders that print the task number and exit 1.

## Code standards

- **TypeScript:** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`. No `any`
  (use `unknown` + zod). No non-null assertions without a comment explaining why it is safe.
- **Validate at every trust boundary with zod:** HTTP bodies/queries, WebSocket frames (both directions),
  env/config, Ollama responses. Parse, don't cast.
- **Layering in the Worker:** `routes → services → repositories/adapters`. Services never import Hono
  or `cloudflare:*` modules; they receive interfaces (ports). This keeps logic testable and makes a
  container (phase 13) a matter of swapping adapters. New code must also run in plain Node, except in the few files
  that are Cloudflare's own: `apps/worker/tsconfig.shared.json` lists them and checks the rest. Shared code never reads a
  header of a certain platform; it uses `c.get("visit")`.
- **Errors:** a typed `AppError { code, httpStatus, message, retryable }`, thrown by services, mapped once
  by error middleware: OpenAI error shape on `/v1`, `{ error: { code, message } }` on `/api`.
  No empty `catch`. No swallowing promise rejections.
- **Logging:** structured JSON with `requestId`. **Never log** API keys, session tokens, TOTP codes,
  passwords, the node token, or prompt/response content.
- **Streaming first:** never buffer a whole model response unless the client asked for non-streaming.
- **Frontend:** TanStack Query for server state; no global state library; render model output with
  react-markdown **without raw HTML** (model output is untrusted).
- Prefer small pure functions. Do not add abstractions beyond the ports listed in ARCHITECTURE.
- No new dependency without a one-line justification in the task plan.

## Testing rules

- Every task adds tests. Services: unit tests. Routes: integration tests through the Hono app with a
  real local D1 (`@cloudflare/vitest-plugin`). Connector: fake Ollama HTTP server + fake hub WS server.
- These paths must always have tests: API key auth, session auth + CSRF, lockout, stream bridging
  Worker↔DO↔connector, cancellation, node offline/paused, queue full/timeout, protocol schema parsing.
- Every test fails if it logs a secret or private text (`test/log-guard.ts`, SECURITY §11). Write private
  text in tests as `…-TEXT` (`PROMPT-TEXT`, `TITLE-TEXT`), so the guard can recognise it.
- A task is done only when `pnpm typecheck && pnpm lint && pnpm test` pass.

## Cloudflare Free plan design rules

They hold for the Cloudflare path and for all code that both paths share.

- **10 ms CPU per request.** Time spent waiting on network, D1, or the Durable Object does not count,
  but parsing, hashing and JSON work does. Keep request paths light; stream instead of buffering;
  never read or re-encode a model stream in the Worker, NodeHub builds the client's bytes (ADR-015);
  password hashing cost is measured and fixed (see SECURITY).
- **100,000 Worker requests/day; 50 subrequests per request.** Batch D1 statements (`db.batch`), no N+1.
- **D1 free:** 500 MB per database, daily row-read/row-write limits; over-limit queries fail until
  00:00 UTC. Index every filter column used by the dashboard; enforce retention (see DATA_MODEL).
- **Durable Objects:** always use the WebSocket Hibernation API (`ctx.acceptWebSocket`); use
  `setWebSocketAutoResponse` for ping/pong; never `setInterval` inside the DO. `setTimeout` is allowed
  only for timers of in-flight requests (the DO is awake then); anything scheduled while idle uses the
  DO alarm.
- Do not add any binding/product that can bill (or needs the Workers Paid plan) without asking.

## Out of scope (do not build unless the maintainer adds it to the roadmap)

Agents, tool/function calling, RAG/embeddings, several users or roles in one installation, billing,
image/vision input, multiple nodes, mobile app, cloud model providers (parked, see ROADMAP). Using Claude through a
Claude Pro/Max subscription login is not permitted by Anthropic's terms: cloud models may only be added later via
official API keys (ADR-010).

## Glossary

- **Maintainer** — the person who runs this project, approves plans and commits.
- **Owner** — in documents and code: the admin of one installation. In version 1 the same person.
- **Installation** — one deployed llm-hub with its own database, secrets, admin and PC.
- **Path** — a way to deploy: Cloudflare, or the container (ADR-017).
- **Node** — the owner's PC running Ollama + connector.
- **Connector** — the Node service on the PC that speaks the hub protocol.
- **NodeHub** — the Durable Object that holds the connector's WebSocket, queue and node state.
- **Engine** — the local inference server (Ollama).
- **Application** — a registered client of the API (a script, an app); owns API keys.
- **Exposed model** — an installed model that is allowed to be served.
- **Alias** — a stable name (e.g. `chat-default`) that points to an exposed model.
