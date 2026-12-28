> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Architecture

> **Describes what is built today.** Planned changes are in [ROADMAP.md](ROADMAP.md) and come before this
> document; each task updates it. [What counts when](INDEX.md).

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
  H -- "SQL (logs, answers, audit)" --> D
  C -- "outbound WSS, node token" --> H
  C -- "HTTP (local network only)" --> O
```

| Component | Responsibility | Does NOT |
|---|---|---|
| **Worker** | Auth (session + API key), validation, OpenAI translation, persistence (D1), usage logging, serving the SPA | Hold long-lived state; talk to the PC directly |
| **NodeHub DO** (one instance, `idFromName("primary")`) | Accept the connector WebSocket; node presence + metrics; request queue + concurrency; per-key rate limits; pause state; route frames by request/op id; enforce timeouts; encode the answer and write its log row (ADR-015) | Authenticate end users |
| **D1** | Admin, sessions, apps, keys, models config, aliases, usage logs, chat history, audit | Hold live node state |
| **SPA** | Dashboard, apps & keys, models, logs, chat, settings | Store secrets (API keys are shown once, never persisted client-side) |
| **Connector** | Maintain hub connection; run inference via engine adapter; model ops; collect GPU metrics; keep a history of numbers on the PC; show them on a page that only this PC can open (API §5) | Accept connections from other devices; expose Ollama |
| **Ollama** | Load models and generate tokens on the GPU | Be reachable from outside the PC |

**SPA routes** (task 2.6, `apps/web/src/router.tsx`): `/login`, `/login/enroll`, `/login/verify`
choose themselves by the session's state (`GET /api/auth/me`); every other page (`/`, `/apps`,
`/apps/:appId`, `/models`, `/logs`, `/chat`, `/settings`, 404) sits behind a guard that needs
a session with the second factor passed, the same rule the Worker enforces on `/api` (task 2.5).
`/chat/:chatId` opens one chat; `/chat` is a new one. The logs have four tabs: `/logs` (requests, with the
filters in the address), `/logs/security`, `/logs/changes` and `/logs/pc` (the audit log by category);
`/logs/audit` leads to the second. Pages other than the first login steps are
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
  W->>W: verify HMAC, revoked/expired (else 401, body not read)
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

**Two D1 round trips ([BACKLOG](../v1/BACKLOG.md) D6, settled in task 3.4).** The key is checked first, on its own, so a
caller without a valid key is refused before the Worker reads its body (up to 1 MB). The second
batch loads what depends on the body. The extra round trip is small next to the time to first token.

**Cancellation.** If the client disconnects, the Worker's response stream is cancelled → the Worker
cancels its read of the DO response body → the DO's stream `cancel()` callback sends
`inference.cancel {id}` → the connector aborts its `fetch` to Ollama (AbortController), which stops
generation → connector replies `inference.done {finishReason:"cancelled"}`. The hub logs status
`cancelled` without token counts, and charges the key an estimate. Spike A proved this chain works, locally and deployed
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
| Queue | memory | priority `interactive` (chat) before `api`; the API keys take turns, each one's own requests in order |
| Rate windows per key | memory | sliding window; resets on eviction (ADR-011) |
| Ops `opId → {kind, status, progress, error}` | DO storage | model pull/delete progress, polled by the SPA |

Defaults (configurable via Worker vars passed in requests, or constants in `hub/config.ts`):

| Setting | Default |
|---|---|
| Requests at once | 1, or what the PC offers in `hello` (its setting `PARALLEL_REQUESTS`), at most 8 |
| Max queue length | 8, of which one API key can take 4 → `KEY_QUEUE_FULL` |
| Max queue wait | 60 s → `QUEUE_TIMEOUT` |
| First-token timeout | 120 s (model cold-load on a laptop) → `TIMEOUT_FIRST_TOKEN` |
| Idle timeout between deltas | 30 s → `TIMEOUT_IDLE` |
| Max request duration | 10 min |
| Text that waits for a client that does not read | 4 MB for one answer, 32 MB for all together |
| Presence: offline if no auto-pong for | 60 s (via `getWebSocketAutoResponseTimestamp`) |

**Load test** (tasks 7.6 and 11.4). `pnpm load:test <address> [model] [--parallel <n>]` sends 64 to 87 questions through
`/v1`: one that loads the model, 50 one after the other, some long ones to measure the speed, `n` + 9 at once, and one at
the end. `n` is the PC's `PARALLEL_REQUESTS`, 1 if left out. All come from one key, so of those at once `n` run, four wait
and five get `key_queue_full`; another number is reported. It prints counts, times, tokens per second and error codes only.
It needs a key with a limit of 100 requests per minute (the default is 20), and nobody else may use the PC meanwhile. The
same load runs in CI against the local Worker and the container's program (`contract/load.test.ts`).

**Do the limits fit?** Worked out from the speeds in LOCAL_NODE §5, for answers of 1,024 tokens (the default maximum) and all
8 places taken, not tried with a full queue on a real card:
- **2 at once:** the last one waits about 40 s. **4 at once** with a context length of 2048: about 25 s. Both stay below 60 s.
- **1 at once:** about 70 s, so the last one can get `QUEUE_TIMEOUT`. One key alone has 4 places: about 45 s.
- **When a part of the model runs on the processor,** an answer takes 40–55 s, and the second four can reach the limit.
- **First token:** at most 12 s in the measurements, far below 120 s.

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
(`hello` timeout, cleanup of ended model operations) share the single DO alarm: keep a small map of named
deadlines in DO storage and always set the alarm to the earliest one.

**Several requests at once** (task 11.2). The number belongs to the connection and is kept with its socket. Requests run
together only when they have **the same model and context length**: for another one Ollama waits until every running
answer has ended and loads the model again, and the first-token timer would already run. The next request in the
queue's order, if it does not fit, holds back those behind it, so each gets its turn; chats still go first.

**Several API keys** (task 11.3). A busy key must not stop another one:
- One key can have 4 requests waiting; running ones do not count. The next one gets `key_queue_full`, also when other
  places are free. Chats have no such limit, but share the 8 places: two busy keys can fill them.
- The next API request comes from the key whose last turn is longest ago. A request that has to wait for another model can
  be overtaken by each other key about once, never without end. The turns are in memory, like the rate windows.

**Clients that do not read** (task 13.4). Nothing slows the PC down, so what a client does not read waits in the hub's memory.
Before a piece of an answer is written, `hub/unread-limit.ts` looks at what waits. Above 4 MB, more than two minutes of a fast
model, it cuts this client off; when all answers together have more than 32 MB, the one with the most. The connection
breaks, the PC stops, and the request is logged as `cancelled`. An answer in one piece is never cut off by its own size.
On Cloudflare an answer that has already ended is not counted: the runtime does not say what is left of it.

**Quota.** The Worker checks the monthly quota before a request, the hub counts the tokens after it. Requests that were
accepted before can exceed it, at most by about (requests at once + 4 waiting) × (context length + longest answer). With
the defaults that is 5 × (4096 + 1024) = 25,600 tokens. An exact quota would have to reserve the most a request can use,
and refuse many that would have fitted.

**What happens at the same time** (task 11.1). The order of two events is not fixed; this holds in every order.

| Together | Result |
|---|---|
| Pause, and requests | Running requests finish; all others get `node_paused`. The unload is sent after the last one |
| Pause, and a model load | The load is refused, or it is sent before the unload and the connector stops it |
| Resume right after a pause | Requests run at once. A late answer to the unload changes nothing |
| A new connector, and requests | Running ones fail with `NODE_DISCONNECTED`; waiting ones run on the new connector |
| The connection is lost | Running and waiting requests and all model operations fail; nothing more is sent on it |
| A cancel, and the last token | One end and one row in the log, which says what the client got |
| The same model operation several times | One operation, with one id |
| Cancel of a model operation, and its result | The PC's answer counts |
| Delete or unload, and an answer of that model | The PC waits about 15 s for the answer to end, then the operation fails (PROTO §7) |
| A key is revoked or deleted, and its requests | Accepted ones finish, waiting ones too; the next one gets 401 |
| Two messages in one chat | Both are stored and answered |
| An edit, and another message or edit in that chat | The edit gets 409 and changes nothing, unless it was first |
| Two new answers for the same old one | The first takes its place, the second is not stored |
| A password change, and a login | SECURITY §3 |

Tests: `worker/test/together.test.ts` for the hub, `connector/test/together.test.ts` for the PC, and the tests of each service.

**Metrics.** On each `node.metrics` frame (every 30 s) the DO replaces the latest snapshot in its storage. The
dashboard shows it; no history is kept in the cloud (ADR-020). The connector keeps
one on the PC and shows it on a page there (API §5, DATA_MODEL "History on the PC").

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
newest 200 messages (`services/chat.ts`, `services/answer.ts`). Settings come from the request, then the
preset, then the model.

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
hub/           hub.ts: the hub's logic, with queue.ts, presence.ts, ops.ts, inference.ts (it also writes node audit
               events, and the rows when a request ends; through services/ and repositories/);
               platform.ts: what it needs around it; NodeHub.ts: the Durable Object around it
openai/        request schema, response/chunk builders, SSE encoder, error mapping (pure; the encoders run in the hub)
```

Ports used by services (interfaces in `services/ports.ts`):
`HubClient`, `Clock`, `IdGen`, `Crypto` (random bytes/tokens, SHA-256, HMAC-SHA256, AES-256-GCM,
`timingSafeEqual`, password hash/verify, TOTP secret/verify/`otpauth` URL; adapter
`adapters/crypto.ts` over the pure WebCrypto code in `src/lib/`, which `scripts/` share),
and repository interfaces. Production implementations live in `adapters/` and `repositories/`.

**What only Cloudflare has** is in a few files (ADR-017): `index.ts`, `app.ts`, `env.ts`, `scheduled.ts`, `hub/NodeHub.ts`, and
`hub.ts`, `hub-client.ts` and `cloudflare-visit.ts` in `adapters/`. Everything else also runs in plain Node. `pnpm typecheck`
compiles it without Cloudflare's types (`apps/worker/tsconfig.shared.json`), and the tests run on Node, too (§9 "Tests").

| The shared part | gets from its platform |
|---|---|
| `buildApp` (`build-app.ts`) | check of the settings, connection to the hub, answer to a connector's upgrade, and for each request the visitor's address, the site's own origin and whether it came over https (`Visit`) |
| `Hub` (`hub/hub.ts`) | connector sockets, storage with one alarm, background work (`HubPlatform`); database and node token |
| `cleanUp` (`cleanup.ts`) | somebody who calls it once a day |

No shared code reads a header of a certain platform: on another one, the visitor could have written it.

## 7. Failure modes

| Situation | Behavior | Client sees |
|---|---|---|
| PC off / connector not connected | Hub rejects immediately | 503 `node_offline` |
| Node paused | Hub rejects | 503 `node_paused` |
| Queue full | Hub rejects | 503 `queue_full`, `Retry-After: 10` |
| Key has 4 requests waiting | Hub rejects | 429 `key_queue_full`, `Retry-After: 10` |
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
- D1 database `llm-hub`. Its region is chosen when it is created and stays.
- **No installation's settings in the repository** (ADR-018, task 10.4): `wrangler.jsonc` has no `database_id`. Wrangler
  keeps the database that the Worker already uses if the name matches; otherwise it looks for that name in the
  account. This is what wrangler 4.173.1 does; Cloudflare's
  documentation does not describe it, so check it again before a new major version of wrangler. The name is only in
  `wrangler.jsonc`: commands and scripts say `DB`, the binding. `worker/contract/no-settings.test.ts` looks for ids and
  addresses in all files.
- **Create the database and run `pnpm db:migrate:remote` before the first `pnpm run deploy`:** without a database of
  that name, deploying makes a new, empty one. The workflow below stops in that case.
- `pnpm run deploy` builds the web app and the Worker first, then uploads both in one step. The usual way is
  the button in a private copy on GitHub (below).
- Bindings: `DB` (D1), `NODE_HUB` (Durable Object, SQLite-backed class `NodeHub`), `ASSETS`.
- Secrets: `NODE_TOKEN`, `API_KEY_PEPPER` (required from 3.3), `TOTP_ENC_KEY` (required from 2.4).
- Cron trigger (daily, 03:00 UTC): retention cleanup (DATA_MODEL §Retention). It logs one line,
  `retention.done`, with the deleted rows per table. A table that fails does not stop the others, but
  the run then shows as failed in Cloudflare.
- Local dev: `wrangler dev` runs the Worker, D1 and DO locally; the connector points at
  `ws://localhost:8787/node/connect`.

### A private copy

For updating and deploying with a button, an installation has its own repository on GitHub, which is **private**: the logs
of its workflows show the address of the site, and it holds the deployment token (ADR-018). GitHub's "Fork" button does
not fit, because a fork of a public repository is public. Without a private copy, everything works from the PC, too:
[README](PROJECT_README.md#keep-it-up-to-date).

**Set up once** (owner):
1. On GitHub, create a new repository: **private and empty**, without a README or licence.
2. On your PC, get the code and send it there. The public repository is then called `upstream`, and the second line makes
   sure that nothing is sent to it by mistake:
   ```shell
   git clone --origin upstream <address of the public repository> my-llm-hub
   cd my-llm-hub
   git remote set-url --push upstream nothing-is-sent-there
   git remote add origin <address of your private repository>
   git push -u origin main
   ```
3. Cloudflare dashboard → Manage account → Account API tokens → Create token. Give it two permissions:
   role **Editor** on the Worker `llm-hub` only, and **D1 Edit** on this account. Let it expire after a year. The Worker
   has to exist: do [step 2 of the README](PROJECT_README.md#2-put-it-in-the-cloud) first.
4. Private repository → Settings → Secrets and variables → Actions:
   - tab *Secrets*: `CLOUDFLARE_API_TOKEN` with that token;
   - tab *Variables*: `CLOUDFLARE_ACCOUNT_ID` (Cloudflare dashboard, or `wrangler whoami`) and `APP_URL`
     (`https://llm-hub.<account>.workers.dev`, without a path).

Every workflow in the repository can read the token, so only the owner has write access. Use this folder for all commands
about your installation (`pnpm db:backup --remote`, the connector), so that the PC runs the same version as the cloud.
Your settings files are not in Git: `infra/node/.env` stays on the PC.

### Taking over a new version (`.github/workflows/update.yml`, ADR-023)

1. Private repository → **Actions → Update → Run workflow**, on `main`. It merges the new version into the branch
   `update`, runs all checks on it, and only then moves `main` there. Nothing is live yet.
2. **Read the summary of the run:** the new commits, whether the database changes, and whether the PC has to be updated.
   Deploying runs the new code with your Cloudflare token.
3. If the database changes: `pnpm db:backup --remote` on the PC.
4. **Actions → Deploy → Run workflow** (next section).
5. If the summary says so, update the PC, in the folder of your copy:
   ```shell
   git pull
   docker compose -f infra/node/docker-compose.yml up -d --build
   ```

It stops, and `main` stays as it was, when:

| Reason | What to do |
|---|---|
| Files in `.github/workflows` have changed. They decide who gets which token | Look at the change, then merge on the PC with the commands from the summary |
| Your own changes conflict with the new version | Merge on the PC: `git pull`, `git fetch upstream`, `git merge upstream/main`, solve the conflicts, `git push` |
| A check fails | Wait for the next version, or look at the branch `update` |
| `main` has moved in the meantime | Start it again |

### Deploying (`.github/workflows/deploy.yml`, task 7.4)

In your private copy on GitHub: **Actions → Deploy → Run workflow**, on `main`. Merging deploys nothing; the button is the
approval. The run repeats all CI checks on that commit, writes down the database's restore point, applies
waiting migrations, deploys, and looks at the live site (`pnpm check:live`).

- **A migration is waiting:** the run stops, unless the backup box is ticked. Run `pnpm db:backup --remote`
  on the PC first. The backup is not made on GitHub: it holds the chats and the password hash.
- **Migrations only add** (tables, columns, indexes): they are applied a moment before the new version is
  live, so the old version has to work with them, also after a rollback. Remove something only in a later
  deployment, once nothing uses it. A column counts as used while it is in `schema.ts`: Drizzle names every
  column of the table in an `INSERT`, also one that no code sets. So take it out of `schema.ts` first, and drop
  it one deployment later.
- **The connector is not updated.** When it or the protocol changed, rebuild it on the PC (LOCAL_NODE §2).
- **A deployment ends open connections:** the connector joins again by itself; an answer that is being
  written is lost.

**Go back to the version before** (the code only; for the database see DATA_MODEL "Backups"):
```powershell
pnpm --filter @llm-hub/worker exec wrangler rollback
```
Migration `0004` (task 9.9) did not follow the rule above: a version from before it cannot create applications, and
its nightly cleanup reports `node_metrics` as failed. If you go back that far, add the column again, empty. The
newer version works with it, too:
```powershell
pnpm --filter @llm-hub/worker exec wrangler d1 execute DB --remote --command "ALTER TABLE applications ADD COLUMN archived_at INTEGER"
```

## 9. The container path (in progress, phase 13)

Tried (below). Built so far: the separate shared part (13.2, §6) and in `apps/server` the database (13.3), the hub (13.4), the server
(13.5), its commands (13.6), the image and the proxy (13.8). [CONTAINER.md](CONTAINER.md) says how to use it. Nobody has tried it on a
cloud yet (14.4), and its security audit is still to come (13.9). ADR-017: the same app in one Node container on a small VM (AWS, Azure, GCP) or any machine with
Docker. It replaces version 1's plan with Lambda, Postgres and API Gateway.

| Piece | Cloudflare (today) | Container |
|---|---|---|
| Web app, routes, services, repositories, encoders, protocol, connector | shared | shared, unchanged |
| Start and settings | Worker entry, bindings, `wrangler` secrets | Node server, environment variables (built, below) |
| Hub | `NodeHub` Durable Object: hibernating WebSocket, storage, alarm | One hub in the process: WebSocket server, storage in SQLite, timers (built, below) |
| Database | D1 | SQLite file, same tables and migrations (built: [DATA_MODEL](DATA_MODEL.md#the-sqlite-file-of-the-container)) |
| Web app files | Workers Static Assets | From memory, with the same headers (built) |
| HTTPS and visitor's address | Cloudflare (`cf-connecting-ip`) | Caddy; the server reads its headers (built, below and [SECURITY §8](SECURITY.md#8-http-security-headers)) |
| Daily cleanup | Cron trigger | Timer (built) |
| Work after the response | `waitUntil` | Background work that shutdown waits for (built) |
| Copies | Many Workers, one hub | Exactly one |

Two properties of a Durable Object had to be built by hand: no other event comes in while it waits for its storage,
and its storage survives a restart.

### The server (13.5)

`pnpm build` puts all it needs into `apps/server/dist/`: the program in one file, the web app and the migrations.
`node dist/main.cjs` starts it (`pnpm --filter @llm-hub/server start` also reads `apps/server/.env`).

| Setting | |
|---|---|
| `PUBLIC_URL` | The site as visitors see it, like `https://llm-hub.example.com`. `http://` only for `localhost` |
| `NODE_TOKEN`, `TOTP_ENC_KEY`, `API_KEY_PEPPER` | The three secrets, made as in SECURITY §7 |
| `DATABASE_FILE` | Default `llm-hub.db` in the current folder; made when it does not exist |
| `BACKUP_FOLDER` | For the command `backup`; default `backups` in the current folder |
| `HOST`, `PORT` | Default `127.0.0.1` and `8080`. Nobody but the proxy may reach this port (SECURITY §8) |

- **Wrong settings:** the program names them without their values and ends with code 1.
- **One server per database.** Queue, limits and the PC's connection are in memory (ADR-017). A lock on a file next to the
  database (`…-lock`) keeps a second server out. It goes away with the process, also after a crash. A new server
  waits 10 s for the old one to end, then gives up. Of the commands, only `restore` needs the lock.
- **Daily cleanup** at 03:00 UTC, and one minute after each start, for machines that are off at night.
- **Stop** (`SIGTERM`, `SIGINT`), in this order: no new connections; the hub, which ends running answers with an error; clients have 3 s
  to read that; background work; the database. At most about 5 s, and Docker waits 10.
- **An error that nobody caught** is logged (`server.crashed`) and ends the process. Docker has to start it again.
- **Idle connections** stay open for 150 s, longer than Caddy keeps its own (2 minutes). Otherwise a request could meet a
  connection that is just closing.
- **Large uploads** are refused before all has arrived. The proxy has to keep its connections open (Caddy does): on one with
  `Connection: close` the 413 can get lost.
- **Tried** in a read-only Linux container with the connector and Ollama: about 40 MB of memory, and after a restart the
  connector is back in about a second.

### Image and proxy (13.8)

`infra/server/docker-compose.yml` starts two containers. Only Caddy has ports to the outside (80 and 443); the app is in a
network of its own without a way to the internet.

- **The image** (`apps/server/Dockerfile`) is Node with `dist/`, about 370 MB (90 MB compressed), for x86 and ARM. The program is the same for both, so it is
  always built on the builder's own processor. Everything is built inside: the machine needs Docker only.
- **Volumes** with fixed names: `llm-hub-data` (database), `llm-hub-backups`, `llm-hub-certificates`. Everything else is read-only.
- **Caddy** gets the certificate and renews it. It passes everything on to the app and compresses only the web app's files.
  Plain `http://` is redirected for pages. For `/api`, `/v1` and `/node` it goes to the app, which refuses it (SECURITY §8).
- **Leaving:** Caddy closes its connection to the app at once when a client leaves, also while the model is silent.
  That holds only without `flush_interval -1`.
- **Shared connections:** Caddy sends many visitors' requests on the same connection to the app. When the app refuses a large body,
  it must throw the rest away and keep that connection. At first it did not, and the next visitor got a 502 (`server.ts`).
- **While the app is away,** Caddy answers 502. A streamed answer that is running breaks off.
- **HTTP/2, not HTTP/3,** whose port (443/UDP) is not open.

### Commands (13.6)

The same program with a word after it, and with the same settings:

| `node dist/main.cjs …` | | Server |
|---|---|---|
| `admin-create` | Creates the only admin, with the questions of `pnpm admin:create` (SECURITY §2) | running or not, but started once: it makes the database |
| `backup` | Saves a checked copy of the database | running or not |
| `restore <file>` | Puts a backup in the place of the database, also one from Cloudflare | stopped |

What is in a backup, and how to move from Cloudflare: [DATA_MODEL](DATA_MODEL.md#backups-of-the-container).
In the container they run with `docker compose exec`, `restore` with `run` while it is stopped ([CONTAINER.md](CONTAINER.md)).

### The hub on Node (13.4)

`apps/server/src/hub/`: `node-hub.ts` holds the connections and brings the events to the shared `Hub`, `storage.ts` is a table in the
database file ([DATA_MODEL](DATA_MODEL.md#the-sqlite-file-of-the-container)), `upgrade.ts` is the way of a connector into the hub.

- **One event after the other.** Each event (a call, a frame, a close, the alarm) gets a turn of Node's event loop of its own.
  Storage and database answer at once, so all that follows from it is finished before the next turn. Without this,
  five equal downloads at the same instant all started. **A handler in the hub must therefore not wait for anything slower**,
  such as the network, between reading and changing its state.
- **Connecting.** The app checks the token like any other request. When it is right, the app answers 204 inside the process, and
  only then the socket becomes a WebSocket. The access log has this 204, where Cloudflare has 101.
- **Errors** in an event are logged (`hub.event_failed`) and do not end the process. A failed alarm rings again after a minute.
- **Large frames:** above 1 MiB the hub closes with 4413, as on Cloudflare; above 2 MiB `ws` closes with 1009 before the frame is in memory.
- **Stopping:** connections are closed with 1001, so running and waiting answers end with `node_disconnected`, and the hub waits
  until all is written. A connector that does not answer is cut off after 2 s.

### Tests (13.7)

Both paths have to pass the same tests. A new test file takes part on both by itself; the few that cannot are named in the
configurations.

| Tests | Cloudflare | Container (`apps/server`) |
|---|---|---|
| `apps/worker/test/`: routes, services, hub | inside workerd, with D1 | in Node, with an SQLite file (`vitest.shared.config.ts`) |
| `apps/worker/contract/`: a running llm-hub from outside. OpenAI SDK, stopping, load, attacks, the connector's own program | the real Worker (`on-cloudflare.ts`) | the built program, a process behind a small proxy (`vitest.contract.config.ts`) |
| `apps/server/test/image/`: an installation as in CONTAINER.md, with its own names and ports | — | the image, Caddy, volumes. Needs Docker, so not in `pnpm test`: `pnpm --filter @llm-hub/server test:image` |
| Only one path | D1 backups, migrations, Cloudflare's settings | database file, visitors behind the proxy, commands, stopping, a crash |

A setup file says how llm-hub starts (`startWith` in `contract/harness.ts`). A test there takes `hub.origin` and `hub.from(ip)`
instead of an address or header of one platform. What the container's program and the connector write is searched for secrets and private text.
In CI, the job `quality` has the Cloudflare path and all other checks, `container` the tests of the container path and of its image.
Once, by hand, all contract tests also ran through the real Caddy (13.8).

### What the spike showed (13.1, 2026-12-28)

The unchanged app, `NodeHub.ts` included, ran in Node behind small stand-ins for what Cloudflare provides (about 150
lines, thrown away). The unchanged connector and a real Ollama worked with it, and so did all 77 contract tests that
need a server. **The design stays as it is.**

What the hub needs from its platform, and nothing else (since 13.2: `hub/platform.ts`):

| Need | Used for |
|---|---|
| Connector sockets: accept, list, send, close, a small state kept with each, time of the last ping | connection, presence |
| Storage: get, put, delete, list by prefix | pause, inventory, model operations |
| One alarm that survives a restart | `hello` timeout, cleanup of operations |
| Background work | database writes after an answer |
| The database and the node token | logs, chats, closing old connections |

Outside the hub: the visitor's address, answering a WebSocket upgrade (Node cannot make a `Response` with status 101),
and `crypto.subtle.timingSafeEqual`, which only Cloudflare has (since 13.2 `lib/compare.ts` does without it).

| Measured in a Linux container | Result |
|---|---|
| Stop by the client → `inference.cancel` at the connector | 2 ms, slowest of 60: 5 ms; also before the first word and without streaming |
| Stop by the client → graphics card free again | at most about 50 ms |
| Memory at rest, with a connector | 90 MB |
| One answer of 4,000 pieces; four at once | 106 MB; 108 MB |
| One client that reads nothing, answer of 60,000 pieces | 126 MB |
| Eight such clients | 352 MB |
| Killed and started again | the connector is back in about 3 s; a pause is still set |

Three differences that the container has to handle:

1. **Order of events.** Two frames can arrive in one packet. `ws` then delivers the second while the hub still stores the
   first: a `hello` followed at once by `node.inventory` was refused with 4400 in 20 of 20 trials. The contract tests do
   not notice it.
2. **Clients that do not read.** The hub does not look at whether a client keeps up. What it has not read stays in memory,
   also after the answer has ended, and nothing limits the sum.
3. **Errors in event handlers.** Cloudflare logs them; in Node an error that nobody catches ends the process.
