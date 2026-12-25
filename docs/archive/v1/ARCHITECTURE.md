> **ARCHIVED: version 1** (phases 0–7, finished 2026-12-21). A frozen copy, kept for history. **Do not follow it
> and do not update it.** What counts now: [docs/README.md](../../README.md).

# Architecture

## 1. System overview

```mermaid
flowchart LR
  subgraph Clients
    B[Browser - SPA]
    A[Owner's apps / scripts<br/>OpenAI SDK]
  end

  subgraph Cloudflare["Cloudflare (Free plan)"]
    W["Worker (Hono)<br/>/api · /v1 · /node · /health<br/>+ static SPA assets"]
    H["NodeHub Durable Object<br/>socket · queue · rate limits · node state"]
    D[(D1 - SQLite)]
  end

  subgraph PC["Owner's PC (node)"]
    C[Connector - Node.js]
    O[Ollama - GPU]
  end

  B -- "HTTPS, session cookie" --> W
  A -- "HTTPS, Bearer API key" --> W
  W -- "SQL" --> D
  W -- "fetch (stub)" --> H
  H -- "SQL (metrics samples)" --> D
  C -- "outbound WSS, node token" --> H
  C -- "HTTP (local network only)" --> O
```

| Component | Responsibility | Does NOT |
|---|---|---|
| **Worker** | Auth (session + API key), validation, OpenAI translation, persistence (D1), usage logging, serving the SPA | Hold long-lived state; talk to the PC directly |
| **NodeHub DO** (one instance, `idFromName("primary")`) | Accept the connector WebSocket; node presence + metrics; request queue + concurrency; per-key rate limits; pause state; route frames by request/op id; enforce timeouts | Authenticate end users; write usage logs (the Worker does) |
| **D1** | Admin, sessions, apps, keys, models config, aliases, usage logs, chat history, audit | Hold live node state |
| **SPA** | Dashboard, apps & keys, models, chat, playground, settings | Store secrets (API keys are shown once, never persisted client-side) |
| **Connector** | Maintain hub connection; run inference via engine adapter; model ops; collect GPU metrics | Accept inbound connections; expose Ollama |
| **Ollama** | Load models and generate tokens on the GPU | Be reachable from outside the PC |

**SPA routes** (task 2.6, `apps/web/src/router.tsx`): `/login`, `/login/enroll`, `/login/verify`
choose themselves by the session's state (`GET /api/auth/me`); every other page (`/`, `/apps`,
`/apps/:appId`, `/models`, `/chat`, `/playground`, `/settings`, 404) sits behind a guard that needs
a session with the second factor passed, the same rule the Worker enforces on `/api` (task 2.5).
`/chat/:chatId` opens one chat; `/chat` is a new one. Pages other than the first login steps are
separate scripts, loaded when opened (`lazy` routes).

Rules for every page (task 7.3):
- One `h1` that stays when loading fails, inside `Main`, and a title in the route table (`titled(…)`).
- An empty list says so. A page that crashes, or whose script is gone after a deployment, shows a
  message with a Reload button (`route-error.tsx`), never the technical error.
- The keyboard focus is never lost: `routes/root.tsx` moves it to `Main` when a page change took it
  away, and dialogs give it back to what opened them (`hooks/use-return-focus.ts`).
- Text has a contrast of 4.5:1; borders of controls and the focus ring 3:1 (`test/contrast.test.ts`).

## 2. Inference request lifecycle (`POST /v1/chat/completions`, streaming)

```mermaid
sequenceDiagram
  autonumber
  participant App as Client app
  participant W as Worker
  participant D as D1
  participant H as NodeHub DO
  participant C as Connector
  participant O as Ollama

  App->>W: POST /v1/chat/completions (Bearer key, stream:true)
  W->>D: look up key + application by key_id
  W->>W: verify HMAC, revoked/expired/archived (else 401, body not read)
  W->>W: validate body
  W->>D: model config, alias, monthly usage (one batch)
  W->>W: resolve alias, check allowlist + quota
  W->>H: fetch /enqueue {requestId, apiKeyId, rpmLimit, priority:"api", model, messages, options, output, record}
  H->>H: node online? not paused? rate limit ok? queue not full?
  H->>C: inference.request {id, model, messages, options}
  C->>O: POST /api/chat (stream)
  loop tokens
    O-->>C: chunk
    C-->>H: inference.delta {id, content}
    H-->>W: data: {chat.completion.chunk} (200 text/event-stream from the first one)
    W-->>App: same bytes, passed through
  end
  O-->>C: final chunk (counts, durations)
  C-->>H: inference.done {id, usage, timings}
  H-->>W: final chunk(s) + data: [DONE]
  W-->>App: same bytes, passed through
  H->>D: insert request_logs, upsert key_usage_monthly (one batch)
```

**Two D1 round trips (BACKLOG D6, settled in task 3.4).** The key is checked first, on its own, so a
caller without a valid key is refused before the Worker reads its body (up to 1 MB). The second
batch loads what depends on the body. The extra round trip is small next to the time to first token.

**Cancellation.** If the client disconnects, the Worker's response stream is cancelled → the Worker
cancels its read of the DO response body → the DO's stream `cancel()` callback sends
`inference.cancel {id}` → the connector aborts its `fetch` to Ollama (AbortController), which stops
generation → connector replies `inference.done {finishReason:"cancelled"}`. The hub logs status
`cancelled` with whatever usage is known. Spike A proved this chain works, locally and deployed
(ADR-015: 80/80 cancels reached the connector, deployed p50 ≈ 220 ms).

That covers disconnects after the response has started. While the request is queued or the model is
loading there is no response stream to cancel yet, so the Worker calls the hub's `POST /cancel` when
the client's `signal` aborts (task 3.5, PROTO §9).

The runtime notices that a client has gone only when something is written to its stream. The SPA's
stream opens at once, and then the model can be silent for a minute (queued, loading). So the hub
writes an SSE comment to it every 0.5 s (`KEEP_ALIVE_MS`). It takes about four writes, one for each
stage on the way, until the hub hears of it: a stop reaches the connector after about 2 s (measured
locally, `contract/chat-stop.test.ts`; without the comments it did not within 10 s). `/v1` streams get
no comments: they open with the first token, and before that the client's `signal` is used. If such a
stream falls silent later, a disconnect shows with the next token or the 30 s idle limit.

**Who builds the response (ADR-015).** The hub produces the exact bytes the client receives, and the
Worker returns the DO's response body unchanged (it only adds headers). Reading or re-encoding the
stream in the Worker costs 47–99 ms of CPU per 200 tokens, against a 10 ms budget.

**When the response starts.** For `/v1` the hub answers only once it has the first token (streaming) or
the whole answer (non-streaming), so earlier failures still get their proper HTTP status (§7). For
the SPA formats it answers at once and reports failures as `error` events.

**Non-streaming.** Same path; the hub accumulates deltas and returns one `chat.completion` JSON.

**Who writes usage.** The hub, when a request it accepted ends (done, error or cancel), because only
the hub sees the end of the stream. The Worker sends the facts it knows (key, app, source, requested
model) as `record` in `/enqueue`. Requests the hub never accepted (failed validation of model or
quota, queue full, node offline) are logged by the Worker in `ctx.waitUntil`. So no request is
logged twice. Refusals are limited to about 10 rows per key and minute, to protect D1's daily write
limit (DATA_MODEL `request_logs`).

## 3. NodeHub internals

State (in memory unless noted):

| State | Where | Notes |
|---|---|---|
| Connector socket | Hibernatable WebSocket (`ctx.acceptWebSocket`, tag `"connector"`) | At most one; a new connection replaces the old one (old closed with 4000 `replaced`) |
| Node info (from `hello`) | DO storage | engine, versions, inventory snapshot |
| Paused flag, and the unload a pause still owes | DO storage | survives eviction |
| Latest metrics | DO storage | overwritten on every `metrics` frame |
| In-flight map `requestId → {writer, encoder, record, timers, priority, apiKeyId, startedAt}` | memory | the DO cannot hibernate while a request stream is open, so memory is safe here |
| Queue | memory | priority `interactive` (chat/playground) before `api`; FIFO within a priority |
| Rate windows per key | memory | sliding window; resets on eviction (ADR-011) |
| Ops `opId → {kind, status, progress, error}` | DO storage | model pull/delete progress, polled by the SPA |

Defaults (configurable via Worker vars passed in requests, or constants in `hub/config.ts`):

| Setting | Default |
|---|---|
| Concurrency | 1 |
| Max queue length | 8 |
| Max queue wait | 60 s → `QUEUE_TIMEOUT` |
| First-token timeout | 120 s (model cold-load on a laptop) → `TIMEOUT_FIRST_TOKEN` |
| Idle timeout between deltas | 30 s → `TIMEOUT_IDLE` |
| Max request duration | 10 min |
| Presence: offline if no auto-pong for | 60 s (via `getWebSocketAutoResponseTimestamp`) |

**Load test** (task 7.6). `pnpm load:test <address>` sends 62 questions through `/v1`: one that loads the
model, 50 one after the other, 10 at once, and one at the end. With the defaults above, nine of the ten
are answered and one gets `queue_full`. It prints counts, times and error codes only. It needs a key with a
limit of 100 requests per minute (the default is 20), and nobody else may use the PC meanwhile. The same
load runs in CI against the local Worker (`contract/load.test.ts`).

**Free plan.** The hub's running time cannot run out: awake for a whole day it uses about 11,000 of the
13,000 GB-s a day (128 MB × 86,400 s).

**Presence is computed on read**, not by a timer: `online = socket exists && lastAutoResponse < 60 s ago`.
This lets the DO hibernate between requests.

**Pause.** `POST /api/node/pause` sets `paused=true` in DO storage, rejects new work with `NODE_PAUSED`,
fails queued requests with the same code (D7), lets in-flight ones finish, then sends
`model.unload_all` to free VRAM. The hub remembers the unload until the connector confirms it, so it
also happens when the PC was offline or lost its connection. Resume clears both.

**Timers.** In-flight request timers (queue wait, first token, idle, max duration) use `setTimeout`
because the DO is awake while a request stream is open. Deadlines that must fire while idle
(`hello` timeout, 5-minute metrics sampling) share the single DO alarm: keep a small map of named
deadlines in DO storage and always set the alarm to the earliest one.

**Metrics sampling.** On each `node.metrics` frame the DO stores the latest snapshot and adds it to a
running sample in DO storage: the **highest** readings and every loaded model of the current 5 minutes
(by the clock). The last reading alone would miss most requests, which take seconds. The first report
of a new 5 minutes sets the alarm for their end, and the alarm writes the sample to `node_metrics` in
D1. So nothing is scheduled while the PC is offline, and the part before a disconnect is still saved.
A sample that D1 does not accept is logged and skipped.

## 4. Model management flow

```mermaid
sequenceDiagram
  participant S as SPA
  participant W as Worker
  participant H as NodeHub
  participant C as Connector
  participant O as Ollama
  S->>W: POST /api/models/pull {name}
  W->>H: /ops {kind:"pull", name}
  H->>C: model.pull {opId, name}
  H-->>W: {opId}
  W-->>S: 202 {opId}
  C->>O: POST /api/pull (stream progress)
  loop progress
    C-->>H: op.progress {opId, completed, total, status}
  end
  C-->>H: node.inventory, then op.result {opId, ok:true}
  H->>H: store inventory, end op
  S->>W: GET /api/ops/{opId} (poll every 1 s)
  W->>H: /ops/{opId}
  W->>W: on success, upsert models table from inventory
```

Inventory sync: the connector sends `node.inventory` (installed models with metadata from
`/api/tags` + `/api/show`) on `hello` and after every model op. The Worker upserts `models` rows
(`installed=1`, metadata) and marks missing ones `installed=0`, preserving owner settings
(`exposed`, defaults, system prompt).

## 5. Chat (SPA) flow and context window

`POST /api/conversations/:id/messages` → Worker stores the user message, builds the prompt, enqueues
with priority `interactive`, and passes the hub's SSE stream through to the SPA. The hub stores the
assistant message, with its status, when the request ends (ADR-015). The prompt is built from the
newest 200 messages (`services/chat.ts`; `services/answer.ts` is shared with the playground, which stores
only the log row). Settings come from the request, then the preset, then the
model.

**Context builder** (`services/context.ts`, pure function, unit-tested):
1. Budget = `contextLength − min(maxTokens, contextLength / 2) − safetyMargin(256)`. The longest
   answer may be as long as the context, so at least half stays for the chat.
2. Always include the system prompt (request > preset > model default); it counts towards the budget.
3. Add messages newest-first and stop at the first one that does not fit, or at 200 messages.
   Estimate = `ceil(utf8Bytes / 4) + 4` per message (no tokenizer in the Worker; documented
   approximation). English counts as 4 characters per token, other scripts as fewer.
4. The last message is always sent, even if it does not fit: the engine then cuts it.
5. Partial answers are included. Answers without text and all reasoning are not. A cut chat does not
   start with an answer.
6. Return messages in chronological order + a flag `truncated` shown in the UI.

**Title generation.** After the first assistant reply, enqueue a low-cost request (priority `api`,
`max_tokens: 16`) asking for a 5-word title; ignore failures. NodeHub queues this request itself
(`services/title.ts`, `hub/title-sink.ts`), with the chat's model and `num_ctx`, so Ollama does not load the
model again. Until then the title is the beginning of the first message.

**In the browser** (`apps/web`: `lib/chat-stream.ts`, `hooks/use-chat.ts`, `routes/chat/`). The page creates
the chat when its first message is sent, reads the stream with `fetch` and checks every event with zod.
Stop, another chat or another page aborts the `fetch`, which cancels the request on the PC. After the
stream the stored chat replaces the text that was streamed; the page reads it again until the answer
is there, because the hub stores it just after the stream ends.

## 6. Worker internal structure

```
routes/        HTTP only. Validate with zod, call a service, map result → Response.
middleware/    requestId, securityHeaders, errorHandler, sessionAuth, apiKeyAuth, csrf
services/      auth, sessions, apps, keys, models, aliases, usage, chat, inference, audit, node,
               retention (called by the cron, not by a route)
repositories/  one module per table group; return plain objects, never Drizzle rows with extras
adapters/      hubClient (wraps the DO stub, returns its response body untouched), crypto, clock, ids
hub/           NodeHub class + queue.ts, presence.ts, ops.ts (D1 access for metrics samples, node audit
               events, and the rows written when a request ends; through services/ and repositories/)
openai/        request schema, response/chunk builders, SSE encoder, error mapping (pure; the encoders run in the hub)
```

Ports used by services (interfaces in `services/ports.ts`):
`HubClient`, `Clock`, `IdGen`, `Crypto` (random bytes/tokens, SHA-256, HMAC-SHA256, AES-256-GCM,
`timingSafeEqual`, password hash/verify, TOTP secret/verify/`otpauth` URL; adapter
`adapters/crypto.ts` over the pure WebCrypto code in `src/lib/`, which `scripts/` share),
and repository interfaces. Production implementations live in `adapters/` and `repositories/`.

## 7. Failure modes

| Situation | Behavior | Client sees |
|---|---|---|
| PC off / connector not connected | Hub rejects immediately | 503 `node_offline` |
| Node paused | Hub rejects | 503 `node_paused` |
| Queue full | Hub rejects | 503 `queue_full`, `Retry-After: 10` |
| Waited too long in queue | Hub removes from queue | 503 `queue_timeout` |
| Key over its rate limit | Hub rejects | 429 `rate_limited`, `Retry-After` |
| Monthly token quota exceeded | Worker rejects before enqueue | 429 `quota_exceeded` |
| Model not installed / not exposed | Worker rejects | 404 `model_not_found` |
| Connector drops mid-stream | Hub fails all in-flight with `NODE_DISCONNECTED` | Streaming: error event then close. Non-streaming: 502 |
| Ollama error (OOM, bad model) | Connector sends `inference.error` | 502 `engine_error` (message sanitized) |
| No first token in time | Hub cancels | 504 `timeout` (or error event if headers sent) |
| Client disconnects | Cancellation chain (§2) | — (logged as `cancelled`) |
| D1 daily limit exceeded | Query throws | 503 `storage_unavailable`; inference still works if key lookup succeeded |
| Protocol violation (bad frame) | Hub closes socket 4400; connector reconnects | In-flight requests fail with `PROTOCOL_ERROR` |

Once a streaming response has started (HTTP 200 sent), errors are delivered as a final SSE event
(format in API.md) followed by stream close.

## 8. Deployment topology

- One Worker (`llm-hub`) on `https://llm-hub.<account>.workers.dev`. Custom domain optional later.
  Per-version preview URLs are off (`preview_urls: false`), so this is the only public address.
- D1 database `llm-hub`. Its region is fixed at creation.
- `pnpm run deploy` builds the web app and the Worker first, then uploads both in one step. The usual way is
  the button on GitHub (below).
- Bindings: `DB` (D1), `NODE_HUB` (Durable Object, SQLite-backed class `NodeHub`), `ASSETS`.
- Secrets: `NODE_TOKEN`, `API_KEY_PEPPER` (required from 3.3), `TOTP_ENC_KEY` (required from 2.4).
- Cron trigger (daily, 03:00 UTC): retention cleanup (DATA_MODEL §Retention). It logs one line,
  `retention.done`, with the deleted rows per table. A table that fails does not stop the others, but
  the run then shows as failed in Cloudflare.
- Local dev: `wrangler dev` runs the Worker, D1 and DO locally; the connector points at
  `ws://localhost:8787/node/connect`.

### Deploying (`.github/workflows/deploy.yml`, task 7.4)

On GitHub: **Actions → Deploy → Run workflow**, on `main`. Merging deploys nothing; the button is the
approval. The run repeats all CI checks on that commit, writes down the database's restore point, applies
waiting migrations, deploys, and looks at the live site (`pnpm check:live`).

- **A migration is waiting:** the run stops, unless the backup box is ticked. Run `pnpm db:backup --remote`
  on the PC first. The backup is not made on GitHub: it holds the chats and the password hash.
- **Migrations only add** (tables, columns, indexes): they are applied a moment before the new version is
  live, so the old version has to work with them, also after a rollback. Remove something only in a later
  deployment, once nothing uses it.
- **The connector is not updated.** When it or the protocol changed, rebuild it on the PC (LOCAL_NODE §2).
- **A deployment ends open connections:** the connector joins again by itself; an answer that is being
  written is lost.

**Go back to the version before** (the code only; for the database see DATA_MODEL "Backups"):
```powershell
pnpm --filter @llm-hub/worker exec wrangler rollback
```

**Set up once** (owner):
1. Cloudflare dashboard → Manage account → Account API tokens → Create token. Give it two permissions:
   role **Editor** on the Worker `llm-hub` only, and **D1 Edit** on this account. Let it expire after a year.
2. GitHub repository → Settings → Secrets and variables → Actions:
   - tab *Secrets*: `CLOUDFLARE_API_TOKEN` with that token;
   - tab *Variables*: `CLOUDFLARE_ACCOUNT_ID` (Cloudflare dashboard, or `wrangler whoami`) and `APP_URL`
     (`https://llm-hub.<account>.workers.dev`, without a path).

If the repository becomes public, add an environment with a required reviewer and move the token into it.
Until then every workflow in the repository can read the token, so only the owner has write access.

## 9. Portability (future AWS migration — ADR-012)

| Cloudflare piece | AWS replacement | What changes |
|---|---|---|
| Worker (Hono) | Lambda (Hono AWS adapter) or ECS Fargate (Hono on Node) | Entry point + adapters |
| Static assets | S3 + CloudFront | Build target |
| D1 (SQLite) | RDS Postgres / Aurora | Drizzle dialect + migrations regenerated |
| NodeHub DO | Small always-on Node service (ECS) holding the WebSocket, or API Gateway WebSocket + DynamoDB for connection state | Hub rewritten; protocol package unchanged |
| Cron trigger | EventBridge Scheduler | Config |
| Secrets | Secrets Manager / SSM | Config |

Services, protocol, SPA and connector stay the same.
