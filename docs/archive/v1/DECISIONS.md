> **ARCHIVED: version 1** (phases 0–7, finished 2026-12-21). A frozen copy, kept for history. **Do not follow it
> and do not update it.** What counts now: [docs/README.md](../../README.md).

# Architecture Decision Records

Format: **Context → Decision → Consequences.** Status is "Accepted" unless stated.
To change a decision, add a new ADR that supersedes it; do not edit history.

---

## ADR-001 — Personal, single-user scope
**Context.** A basic ChatGPT/Claude-like platform for one person, without a budget.
**Decision.** Exactly one human user (the admin). No sign-up, no roles, no tenants. Applications and
API keys exist so the owner's own scripts/apps can call the API.
**Consequences.** Simple auth model; no per-user data partitioning. Anything multi-user is out of scope.

## ADR-002 — Host the web app on Cloudflare's serverless Free plan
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
**Context.** A laptop GPU with 4 GB VRAM and 16 GB RAM is enough to start with, and the same machine is
also used for other work.
**Decision.** Default models are ~1–2B parameters at 4-bit quantization. Ollama runs with one loaded
model, one parallel request, and a short keep-alive. The dashboard has a **Pause node** switch that
rejects new work and unloads models so the owner can use the GPU.
**Consequences.** Low VRAM footprint when idle; predictable behavior when the owner needs the GPU.

## ADR-015 — Stream bridge spike findings (Spike A, task 0.5)
**Status.** Accepted. The design change in "Decision" item 2 was accepted on 2026-12-16
(BACKLOG D12).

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
