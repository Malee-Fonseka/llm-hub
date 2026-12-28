# Decisions

**For** contributors. **Answers:** what was decided, when, and why. This is a living document: new decisions are added at
the end. For a readable summary, see [design](design.md).

Format: **Context → Decision → Consequences.** To change a decision, add a new ADR that supersedes it. In an
older ADR only the status line may change, not the text. (One exception: ADR-023, item 4.)

**When two ADRs disagree, the one with the higher number counts.** ADR-001 to 015 were made for version 1, a
single-user app on Cloudflare. ADR-016 and later are for version 2, a product that others can deploy.

## Status

| ADR | Status | What still counts |
|---|---|---|
| 001 Personal, single-user scope | **Superseded** by 016 | One user per installation |
| 002 Cloudflare Free plan | Amended by 017 | One of two ways to deploy, not the only one |
| 003 One origin for SPA and APIs | Accepted | In the container too |
| 004 The PC connects outwards | Accepted | "Durable Object" means the hub, also in the container |
| 005 Ollama behind an adapter | Amended by 016 | An NVIDIA card is the default, not a condition |
| 006 TypeScript and shared protocol | Accepted | |
| 007 D1, Drizzle, UUIDv7, epoch ms | Amended by 017 | In the container: an SQLite file. Not Postgres |
| 008 Normalized events, OpenAI outside | Accepted | |
| 009 One admin, password and TOTP | Accepted | Per installation. The iteration count is a limit of Cloudflare only |
| 010 No Claude subscription login | Accepted | Cloud models are parked (ROADMAP) |
| 011 Queue and limits in the hub | Accepted | Concurrency 1 is a default; a setting on the PC since task 11.2 |
| 012 Ports and adapters | Amended by 017 | The layering. The AWS mapping (Lambda, Postgres) is dropped |
| 013 No agents, tools, RAG | Accepted | |
| 014 Small models, shared PC | Amended by 016 | Defaults for a 4 GB card, not limits of the product |
| 015 Stream bridge | Accepted | The CPU limit concerns Cloudflare only |
| 016 A product, one user per installation | Accepted; one part proposed | |
| 017 Cloudflare, or one container | Accepted | |
| 018 Public product, private deployment | Amended by 023 | Which repository becomes the public one is in 023 |
| 019 Applications can be deleted | Accepted; one part proposed | |
| 020 Small cloud app, local dashboard | Accepted | |
| 021 Versions of the documentation | Amended by 025 | A finished version is archived; numbers are never used twice |
| 022 Licence and name | Accepted | |
| 023 A new public repository, updates by a button | Accepted | |
| 024 Node's own SQLite in the container | Accepted | |
| 025 Documentation by the reader's need | Accepted | |

**Names in older ADRs.** They cite documents by their earlier names, such as ARCH, SECURITY or BACKLOG.
[docs/README.md](../README.md#names-in-code-comments-and-older-decisions) says where each one is now.

**Proposed** means: suggested by Claude and not yet confirmed by the maintainer. Work with it as if it were
accepted, and mention it in the plan of the task it concerns.

---

## ADR-001 — Personal, single-user scope
**Status.** Superseded by ADR-016.

**Context.** A basic ChatGPT/Claude-like platform for one person, without a budget.
**Decision.** Exactly one human user (the admin). No sign-up, no roles, no tenants. Applications and
API keys exist so the owner's own scripts/apps can call the API.
**Consequences.** Simple auth model; no per-user data partitioning. Anything multi-user is out of scope.

## ADR-002 — Host the web app on Cloudflare's serverless Free plan
**Status.** Amended by ADR-017: one of two ways to deploy.

**Context.** Options considered: Oracle Always Free VM (idle-reclamation rule and reports of account
terminations; ARM allowance halved in 2026), Google Cloud e2-micro (1 GB RAM), AWS EC2 (credits expire
after ~6–12 months), DigitalOcean (paid), Alibaba (12-month trial), IBM Code Engine (scale-to-zero,
cold starts), unknown container hosts (no company/terms disclosed).
**Decision.** Cloudflare Workers + Durable Objects + D1 on the Free plan.
**Consequences.** $0 indefinitely, no server to maintain, no sleep/cold-start problem typical of free
PaaS. Constraints: 10 ms CPU/request, TypeScript runtime, Cloudflare-specific primitives. Revisit and
migrate to AWS when the owner can invest (see ADR-012).

## ADR-003 — One Worker serves the SPA and all APIs (same origin)
**Context.** A separate Pages project would put the SPA and API on different origins
(`*.pages.dev` vs `*.workers.dev`), forcing cross-site cookies and CORS.
**Decision.** Use Workers Static Assets: the SPA build is the Worker's `assets.directory` with
`not_found_handling = "single-page-application"` and `run_worker_first` for `/api/*`, `/v1/*`,
`/node/*`, `/health`.
**Consequences.** Same-origin cookies (`SameSite=Strict`), no CORS, one deploy. Static asset requests
are free and do not count as Worker invocations.

## ADR-004 — The PC connects outbound to a Durable Object over WebSocket
**Context.** Serverless functions cannot join Tailscale or hold connections between requests. Exposing
the PC via Cloudflare Tunnel needs a domain and makes the engine reachable from the internet.
**Decision.** A connector on the PC opens an authenticated WebSocket to the `NodeHub` Durable Object.
All inference and model operations flow over that socket (protocol in CONNECTOR_PROTOCOL.md).
**Consequences.** No inbound ports, works behind CGNAT, no domain required, presence detection is
built in (connected = online). We own the protocol: reconnection, heartbeats, cancellation, versioning.

## ADR-005 — Ollama is the engine, behind an adapter in the connector
**Status.** Amended by ADR-016: NVIDIA is the default, not a condition.

**Context.** Docker Model Runner and llama.cpp server are alternatives; Ollama has the richest
management API (list, pull, delete, running models, keep-alive/unload).
**Decision.** Ollama in Docker with NVIDIA GPU. The connector has an `EngineAdapter` interface; the
first implementation is `OllamaAdapter` using Ollama's native API (`/api/chat`, `/api/tags`, `/api/ps`,
`/api/show`, `/api/pull`, `/api/delete`). The engine is never exposed outside the PC.
**Consequences.** Swapping engines later means one new adapter. Native API gives token counts and
timings for metrics.

## ADR-006 — TypeScript everywhere with a shared protocol package
**Decision.** Worker (Hono), SPA (React), connector (Node) all in TypeScript in one pnpm monorepo.
`packages/protocol` holds zod schemas and inferred types for every WebSocket frame and the internal
normalized inference events, imported by both the Worker and the connector.
**Consequences.** One source of truth for the protocol; schema changes are compile-time checked on
both ends.

## ADR-007 — D1 with Drizzle; UUIDv7 IDs; epoch-ms timestamps
**Status.** Amended by ADR-017: SQLite in the container, no Postgres.

**Decision.** Relational data in D1 via Drizzle ORM. Primary keys are UUIDv7 strings (time-sortable).
All timestamps are integer UTC epoch milliseconds.
**Consequences.** Type-safe queries and generated migrations; Drizzle also supports Postgres, easing
an AWS move. D1 free limits drive retention and indexing (DATA_MODEL.md).

## ADR-008 — Normalized events internally, OpenAI-compatible externally
**Decision.** Connector → hub → Worker use a small engine-agnostic event stream
(`start`, `delta`, `done`, `error`). The Worker translates it to OpenAI Chat Completions
(SSE or JSON) on `/v1`, and to the SPA's chat stream on `/api`.
Only a subset of OpenAI parameters is supported; unsupported ones are rejected with 400.
**Consequences.** Engine details never leak into the public API; the public API works with standard
OpenAI SDKs by changing `base_url`.

## ADR-009 — Auth: one admin with password + mandatory TOTP; hashed API keys
**Context.** Workers Free gives 10 ms CPU per request and caps PBKDF2 at 100,000 iterations; Argon2
and bcrypt are not available natively.
**Decision.** Admin password hashed with PBKDF2-SHA256 at an iteration count measured to fit the CPU
budget (Phase 0 spike), stored per hash so it can be raised later. TOTP is mandatory. Login lockout.
Sessions are random tokens stored hashed in D1, sent as a `__Host-` cookie. API keys are random
256-bit secrets, stored as HMAC-SHA256 with a server-side pepper, looked up by a public key ID.
**Consequences.** Password hashing is weaker than OWASP's PBKDF2 guidance; mitigated by mandatory
TOTP, lockout, a long generated password, and the hash never leaving D1. Details in SECURITY.md.

**Addendum (2026-12-14, Spike B / task 0.6): iteration count = 15,000.** Measured on a deployed
Free-plan Worker (`cpuTime` from `wrangler tail`, 13–35 samples per setting). A login-shaped request
(JSON + zod, parse the stored hash, PBKDF2-SHA256, constant-time compare, session token + SHA-256,
cookie; no D1) used, as p50 / max CPU: 10k 3 / 6 ms, **15k 5 / 6 ms**, 20k 6 / 14 ms, 25k 8 / 14 ms,
50k 15 / 23 ms, 100k 32 / 55 ms. 15,000 is the highest count with p50 ≤ ~7 ms and max under 10 ms
(SEC §2 rule). PBKDF2 itself is about 2.5–3 ms per 10,000 iterations; the rest of the login adds
about 1 ms. The deployed runtime rejects more than 100,000 iterations (`NotSupportedError`), but
local `wrangler dev` and Node do not, so our own code must reject counts above 100,000. Over-budget
requests were not stopped (as in ADR-015), which we do not rely on. The count is stored in each hash,
so it can be raised later with rehash-on-login.

## ADR-010 — No Claude via a consumer subscription
**Context.** Claude Pro does not include API access, and Anthropic's terms restrict
consumer-plan OAuth credentials to Claude Code and Claude.ai only.
**Decision.** The platform never uses Claude Pro/Max credentials. Cloud models may be added later
(optional Phase 8) only via official API keys from providers with free tiers (e.g. Gemini, Groq,
OpenRouter) or a paid Claude API key.
**Consequences.** Local models are the default; a provider interface keeps the door open.

## ADR-011 — Queue, concurrency and rate limiting live in the NodeHub
**Context.** One consumer GPU; Worker isolates share no memory; D1 counters would cost writes.
**Decision.** The single `NodeHub` instance owns: in-flight request map, a priority queue
(interactive chat before API traffic), concurrency limit (default 1), per-API-key sliding-window rate
limits (in memory), and node state (online, paused).
**Consequences.** Strongly consistent and cheap. Rate-limit windows reset if the DO is evicted —
acceptable for a personal system. Monthly token quotas use a D1 counter (durable).

## ADR-012 — Ports and adapters to keep an AWS migration cheap
**Status.** Amended by ADR-017: the layering stays, the AWS mapping does not.

**Decision.** Business logic lives in services that depend on interfaces (`Repositories`,
`HubClient`, `Crypto`, `Clock`, `IdGen`). Cloudflare-specific code is confined to `routes/`,
`adapters/`, `hub/` and Wrangler config.
**Consequences.** A move to AWS (Lambda/ECS + RDS Postgres + a WebSocket hub service) rewrites
adapters and the hub, not the domain logic. Mapping in ARCHITECTURE.md.

## ADR-013 — Agents, tools and RAG are out of scope for now
**Decision.** No function calling, no tool execution, no embeddings/vector search. `/v1` rejects
`tools`, `tool_choice`, `response_format`.
**Consequences.** Smaller surface; the normalized event stream and provider interface leave room to add
them later without redesign.

## ADR-014 — Small models by default; the PC is shared with development work
**Status.** Amended by ADR-016: defaults for a 4 GB card, not limits of the product.

**Context.** A laptop GPU with 4 GB VRAM and 16 GB RAM is enough to start with, and the same machine is
also used for other work.
**Decision.** Default models are ~1–2B parameters at 4-bit quantization. Ollama runs with one loaded
model, one parallel request, and a short keep-alive. The dashboard has a **Pause node** switch that
rejects new work and unloads models so the owner can use the GPU.
**Consequences.** Low VRAM footprint when idle; predictable behavior when the owner needs the GPU.

## ADR-015 — Stream bridge spike findings (Spike A, task 0.5)
**Status.** Accepted. The design change in "Decision" item 2 was accepted on 2026-12-16
([BACKLOG](../archive/v1/BACKLOG.md) D12).

**Context.** ARCH §2 streams tokens connector → NodeHub (WebSocket) → Worker (NDJSON body of the DO
`fetch`) → client (SSE), and relies on cancellation travelling back the same way. Spike A built a
throwaway version of that path (branch `spike/stream-bridge`, `apps/worker/spike/RESULTS.md` there)
with a fake connector streaming 200 deltas 20 ms apart, and measured it under `wrangler dev` and
deployed on the Workers Free plan (client and connector on one PC).

**Findings.**
1. **Incremental delivery works.** 200/200 deltas arrive one by one at `curl -N` and the measuring
   client; first delta 100–190 ms after the response headers when deployed. About 20% of
   inter-arrival gaps are < 2 ms deployed (network batching); nothing is held back by the bridge.
2. **The cancellation chain in ARCH §2 works as designed.** Client disconnect → the Worker's stream
   `cancel()` → `cancel()` on its reader of the DO body → the DO `ReadableStream`'s `cancel()`
   callback (same millisecond) → `inference.cancel`. 80/80 trials (20 local, 60 deployed) reached the
   connector; time from client abort to `inference.cancel` at the connector: local p50 127 ms /
   max 131 ms; deployed p50 209–231 ms / max 315 ms (limit: 1 s). It also works when the Worker
   returns the DO body unchanged. The fallbacks (detect a failed write, explicit `/cancel`) never
   fired and are not needed. About 6 deltas per trial were already in flight after the cancel; the
   hub must ignore frames for unknown ids (PROTO §6 already says so).
3. **Hibernation works with the socket attached.** With the connector pinging every 20 s, the DO
   was evicted between every state read 30 s apart (7 of 7), the socket stayed connected, and
   `getWebSocketAutoResponseTimestamp` kept advancing (always < 20 s old). "Presence computed on
   read" (ARCH §3) is confirmed. Local `wrangler dev` also evicts idle DOs (after ~5 s).
4. **Re-encoding the stream in the Worker costs far more CPU than the 10 ms budget.** Worker
   `cpuTime` per streamed request: returning the DO body unchanged 0–1 ms (even for 2 000 deltas);
   a JS loop that reads and re-emits chunks without JSON work 47–49 ms per 200 deltas; the planned
   NDJSON → OpenAI SSE mapping 47–99 ms per 200 deltas and 618 ms per 2 000. The cost is mostly
   per-chunk stream handling in JS, not JSON. None of these requests were stopped, so the limit is
   not enforced per request today, but this must not be relied on (CLAUDE.md "10 ms CPU").
   DO invocations (each WebSocket message, `/enqueue`) stayed ≤ 5 ms each: per-delta work done in
   the DO is spread over many small invocations.
5. **Smaller notes.** `DurableObject` already defines `connect(socket)` (inbound TCP), so NodeHub
   must not have its own method named `connect`. `wrangler tail` drops most DO events (58 of about
   5 000), so DO behavior in tests and diagnostics should be checked with state or counters, not by
   tailing logs.

**Decision.**
1. Keep the cancellation design of ARCH §2 unchanged (no fallback path). PROTO §6's "ignore late
   frames for unknown ids" is required, not optional.
2. **The Worker never touches stream chunks in JS.** NodeHub produces the bytes the
   client receives: OpenAI `chat.completion.chunk` SSE for `/v1`, the SPA's stream format for
   chat, and the complete `chat.completion` JSON for non-streaming requests (accumulated in the DO).
   The Worker validates, authorizes, calls `/enqueue` with the target format, and returns the DO's
   response body unchanged. The Worker therefore no longer sees the `done` event, so NodeHub also
   writes what depends on it, in one `db.batch` when a request ends: the `request_logs` row, the
   `key_usage_monthly` upsert and, for the SPA chat, the assistant message. The Worker passes the
   facts only it knows (key, app, source, public model name, conversation) in `/enqueue`, and still
   logs requests that the hub never accepted. Rejected alternative: the Worker awaits a "request
   result" call to the DO inside `ctx.waitUntil` and writes the rows itself.
3. **Still to prove in task 1.6:** cancellation *before the first response byte*. `/v1` responses keep
   their HTTP status codes (API §1), so the hub holds back the response headers until the first
   token, or until the end for non-streaming. In that phase there is no response stream to cancel,
   and Spike A only tested disconnects after streaming had started.

**Consequences.** Streaming stays within the Free plan's CPU budget no matter how long the answer
is. The OpenAI mapping code moves from the Worker's `openai/` folder into code the hub calls; it
stays a pure function, so it is still unit-tested in isolation and portable (ADR-012). The DO now
handles D1 writes and stored chat text, not only routing. ARCH §2, §3, §5 and §6, PROTO §9 and
DATA_MODEL describe the new split; tasks 1.6, 1.7, 3.5, 3.6 and 6.3 build on it.

---

# Version 2

## ADR-016 — A product that others deploy; one user per installation
**Status.** Accepted 2026-12-23 (a product). Proposed (one user per installation; BACKLOG D14). Supersedes
ADR-001, amends ADR-005 and ADR-014.

**Context.** Version 1 was built for one person and is finished. Others should be able to use
it, each in their own cloud and with their own PC.
**Decision.**
1. This repository is a product. Nothing in it may assume a certain person, account, address, computer or
   graphics card.
2. Every installation still has exactly one user, the admin, and one PC. No sign-up, no roles, no tenants.
3. What was chosen for version 1 (NVIDIA, 4 GB, one request at a time, small models) stays as a
   **default** that a user can change.

**Consequences.** The simple login and data model stay. Settings, documentation and error messages have to work
for a stranger. Several users or several PCs in one installation stay out of scope: a much larger project.

## ADR-017 — Two ways to deploy: Cloudflare, or one container
**Status.** Accepted 2026-12-22. Amends ADR-002, ADR-007 and ADR-012.

**Context.** The product should run on AWS, Azure and GCP as well as on Cloudflare. Native services of each cloud
(for AWS: Lambda, RDS, API Gateway) would mean one version per cloud to build, test and document.
**Decision.**

| Path | For | Runs |
|---|---|---|
| **Cloudflare** | Free of charge, no server to look after | Worker, Durable Object, D1, as today |
| **Container** | AWS, Azure, GCP, or any machine with Docker | One Node container on a small VM with web app, API, hub and an SQLite file; a reverse proxy in front for HTTPS |

1. Both paths share the web app, the API, the services, the repositories, the hub's logic, the protocol and the
   connector. Only thin adapters differ.
2. The container uses **SQLite**, so tables and migrations are shared. No Postgres.
3. Exactly **one** copy of the container runs: queue, limits and the PC's connection are in its memory.
4. The Cloudflare path must not get worse for the sake of the container.

**Consequences.** One package to test for all VMs. The user of a VM looks after updates, firewall, backups and a
domain name. The same tests have to run on both paths. A Durable Object holds other events back while it uses
its storage and Node does not, so the container's hub must do that itself.

## ADR-018 — Public product repository, private deployment
**Status.** Accepted 2026-12-23. Amended by ADR-023.

**Context.** An installation needs settings and a deployment token that must not be public. A GitHub fork of a public
repository is always public, so it does not fit.
**Decision.**
1. The public repository is the product (task 10.7).
2. An installation is deployed from a **separate private repository**: a copy with the public one as its
   `upstream` remote. New versions are merged from there.
3. Whatever belongs to one installation (addresses, account and database ids, tokens, backups, personal data)
   lives in the private copy, in GitHub's secrets and variables, or on the user's machine. Never here.

**Consequences.** The public repository never holds a deployment secret. An update is
a merge, so files that every installation has to change cause conflicts and must be avoided.

## ADR-019 — Applications can be deleted
**Status.** Accepted 2026-12-23, also that archiving goes away (BACKLOG D15). Replaces the version 1
rule "archived, never deleted".

**Context.** An application could only be archived. That cannot be undone, keeps its name taken and leaves it in the
list.
**Decision.** An application without an active key (all revoked or expired, or none) can be deleted, with its keys
and their monthly totals. Its request logs stay until their normal end and are shown as "Deleted application".
With an active key, deleting is refused. Archiving is removed.
**Consequences.** Monthly totals of a deleted application are lost. A request that is still running when its key is
deleted must still get its log row.

## ADR-020 — A small cloud app, and a local dashboard for details
**Status.** Accepted 2026-12-23.

**Context.** Some parts of the web app have little use, and a live view through Cloudflare costs its free limits.
**Decision.**
1. The cloud dashboard shows whether the PC is online, whether it is used, and whether something fails.
2. Tokens by model, time to first token and the GPU history move to a **local dashboard**, a page that the connector
   serves to its own PC. The hub stops saving GPU samples.
3. The playground is removed.
4. The local dashboard never shows or stores prompts or answers.

**Consequences.** Less code to secure, document and run on two paths. The connector gets its first listening port, on
`127.0.0.1` only, and a small history of its own. Between tasks 9.3 and 12.3 those charts exist nowhere.

## ADR-021 — Versions of the documentation
**Status.** Accepted 2026-12-23. Amended by ADR-025.

**Context.** Version 1's documents forbid things that version 2 needs. A person or an agent that reads them as rules
gets stuck.
**Decision.**
1. `docs/*.md` is always the current version. A finished version is copied to `docs/archive/<version>/`, marked as
   archived, and never changed again.
2. Task and decision numbers are never used twice. Version 2 starts with phase 9, D14 and ADR-016.
3. What wins when documents disagree is written in [docs/README.md](../README.md).

**Consequences.** Old references in code comments stay valid. Documents that describe the code say what is true
today; plans live only in ROADMAP and BACKLOG.

## ADR-022 — Licence and name
**Status.** Accepted 2026-12-24 (BACKLOG D21, D22).

**Context.** Without a licence, others can read a public repository but may not use it. Every package that llm-hub uses
has a licence that fits with MIT (MIT, ISC, BSD, Apache-2.0), checked on 2026-12-24.
**Decision.** The licence is **MIT**, and the copyright line names the "llm-hub contributors". The name `llm-hub` is final.
**Consequences.** Everybody may use, change and sell it, without having to publish changes. Contributions come under
the same licence. A published image contains other packages and has to carry their licence texts (task 14.3). The models
are not part of llm-hub: each has its own licence.

## ADR-023 — A new public repository, and updates by a button
**Status.** Accepted 2026-12-24 (BACKLOG D23). Amends ADR-018.

**Context.** When a private repository becomes public, GitHub also shows its old workflow runs with their logs, and old
commits stay reachable through its pull requests, even after the history was rewritten. An owner needs an easy and safe
way to get new versions into the private copy.
**Decision.**
1. The public repository is a **new** one and starts with **one commit**. Development goes on there.
2. Code goes in one direction only: from the public repository into private copies. Nothing in a private copy has a way
   to write to the public one.
3. A workflow, **Update**, merges a new version into a private copy. Somebody presses the button; it checks the result, and
   it never deploys. When workflow files have changed it stops, because they decide who gets which token.
4. No file says anything about a certain person, computer, place or installation. For this, single passages of older
   ADRs and of the archive were made neutral once, although ADR-021 says that the archive is not changed.

**Consequences.** The public history does not show how version 1 was made; the archive does. Update and Deploy refuse to run
in a public repository, because everybody could read their logs. An update with changed workflow files takes a few
commands by hand.

## ADR-024 — Node's own SQLite in the container
**Status.** Accepted 2026-12-28 (task 13.3). Fills in ADR-017.

**Context.** The container needs an SQLite file with the same tables and repositories as D1. The first idea was Drizzle's
libSQL driver, which has the `batch()` that the repositories use, with the new package `@libsql/client`.
**Decision.**
1. `node:sqlite`, which is part of Node and which the connector uses already. A small adapter gives it the methods of D1
   that Drizzle calls (`SqlDatabase` in `apps/worker/src/db/client.ts`), so there is one Drizzle driver on both paths.
2. The same migration files, noted in the same table as `wrangler d1 migrations apply` does (`d1_migrations`). A version
   that finds a migration it does not know refuses to start.
3. Every write is on the disk before it counts (`synchronous = FULL`).

**Consequences.** No new package and no native code to build for each processor. A query holds up the whole process while it
runs, which is fine for one user and measured in DATA_MODEL. Methods of D1 that Drizzle does not call are missing on purpose.

## ADR-025 — Documentation by the reader's need
**Status.** Accepted 2026-12-28. Amends ADR-021.

**Context.** Development pauses in the middle of version 2. The documents had grown with each task: they mixed what exists with
how it came about, a reader could not easily see what is finished, and the README was a full manual.
**Decision.**
1. The documentation is sorted by what a reader wants, after the Diátaxis model: `tutorial/` to learn, `guides/` to get
   something done, `reference/` to look something up, `explanation/` to understand. The README is only the entry.
2. Every document says for whom it is, which question it answers, and its status: **built**, **partial** or **planned**.
   Reference documents describe only what is built.
3. There is one roadmap, which tells the whole project in order, from phase 0 on. The separate backlog is dropped: what it said
   about open tasks is in the roadmap.
4. The documents of version 2 until this day are in `archive/v2-dev/`, although version 2 is not finished. These records stay
   in use and are not archived.
5. Section numbers of the reference documents stay as they were, because comments in the code cite them.

**Consequences.** Numbers of tasks, decisions and ADRs still go on and are never used twice. When a task changes something, its
reference document and the status tables of the README and the roadmap change with it.
