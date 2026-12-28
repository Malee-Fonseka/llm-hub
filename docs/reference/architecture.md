# Architecture

**For** contributors. **Answers:** which parts exist, what each one does, and how a request travels through them.

> **Status:** describes what is built. The container path (§9) is **partial**: it works and is tested on a PC, but has not
> run on a cloud, and its security audit is open. Plans are only in the [roadmap](../ROADMAP.md).

For the reasons behind this design, read [design](../explanation/design.md).

## 1. System overview

```mermaid
flowchart LR
  subgraph Clients
    B[Browser: web app]
    A[Scripts and apps: OpenAI SDK]
  end
  subgraph Cloud["Cloudflare, or one container"]
    W["App<br/>/api, /v1, /node, /health, web app files"]
    H["Hub<br/>connection, queue, limits, node state"]
    D[("Database<br/>D1 or SQLite file")]
  end
  subgraph PC["The owner's PC"]
    C[Connector]
    O["Ollama (GPU)"]
  end
  B -- "HTTPS, session cookie" --> W
  A -- "HTTPS, API key" --> W
  W --> D
  W --> H
  H --> D
  C -- "outgoing WebSocket, node token" --> H
  C -- "HTTP, local only" --> O
```

| Component | Does | Does not |
|---|---|---|
| **App** (`apps/worker`) | Login and API key checks, validation, settings and chats, starting a request, serving the web app | Hold long-lived state, talk to the PC directly |
| **Hub** (`apps/worker/src/hub`) | Holds the connector's WebSocket, queue, rate limits, pause and timeouts; writes the answer's bytes and its log row | Authenticate end users |
| **Database** | Admin, sessions, applications, keys, models, aliases, usage, chats, audit log | Hold live node state |
| **Web app** (`apps/web`) | Dashboard, applications and keys, models, logs, chat, settings | Store secrets: an API key is shown once |
| **Connector** (`apps/connector`) | Connects to the hub, runs requests and model operations, reads the GPU, keeps a history of numbers, serves the local page | Accept connections from other devices |
| **Ollama** | Loads models and generates text on the GPU | Be reachable from outside the PC |

### Pages of the web app

| Address | Page |
|---|---|
| `/login`, `/login/enroll`, `/login/verify` | Login steps. They choose themselves by the session's state |
| `/` | Dashboard |
| `/apps`, `/apps/:appId` | Applications and their API keys |
| `/models` | Models, downloads and aliases |
| `/logs`, `/logs/security`, `/logs/changes`, `/logs/pc` | Requests, and the audit log by category |
| `/chat`, `/chat/:chatId` | A new chat, or a stored one |
| `/settings` | Password and sessions |

Every page except the login steps needs a session with the second factor passed. The server enforces the same rule on `/api`.

Rules for every page: one `h1` inside `Main` and a title in the route table; an empty list says that it is empty; a page that
crashes shows a message with a Reload button; keyboard focus is never lost; text has a contrast of at least 4.5:1, control
borders and focus rings 3:1.

## 2. Life of an inference request

`POST /v1/chat/completions` with streaming:

```mermaid
sequenceDiagram
  autonumber
  participant App as Client
  participant W as App
  participant D as Database
  participant H as Hub
  participant C as Connector
  participant O as Ollama
  App->>W: request with API key
  W->>D: look up the key
  W->>W: check key, then read and validate the body
  W->>D: model, alias and monthly usage (one batch)
  W->>H: /enqueue
  H->>H: online? not paused? rate limit? queue place?
  H->>C: inference.request
  C->>O: POST /api/chat
  loop for each piece
    O-->>C: chunk
    C-->>H: inference.delta
    H-->>App: OpenAI chunk (the app passes the bytes on)
  end
  C-->>H: inference.done
  H-->>App: last chunk, [DONE]
  H->>D: log row and monthly usage (one batch)
```

- **The key is checked before the body is read,** so a caller without a valid key costs little.
- **The hub produces the exact bytes that the client receives.** The app returns them unchanged. Handling the stream in the
  Worker would cost 47–99 ms of CPU per 200 tokens, and the free plan allows 10 ms (ADR-015).
- **When the response starts:** `/v1` waits for the first token (streaming) or the whole answer (not streaming), so earlier
  failures keep their HTTP status. The web app's chat stream starts at once and reports failures as `error` events.
- **Who writes the log:** the hub for every request it accepted, the app for those refused before. No request is logged twice.

**Cancellation.** When the client leaves, the app's stream is cancelled, then the hub's, which sends `inference.cancel`. The
connector aborts its call to Ollama and the GPU is free. Deployed on Cloudflare, a cancel typically reached the connector
after about 0.2 s. Before the response has started, the app calls the hub's `/cancel` instead.

The runtime notices a missing client only when it writes. A model can be silent for a minute, so the hub writes a comment to
the chat stream every 0.5 s, and a stop arrives after about 2 s. `/v1` streams get no comments: if one falls silent, a
disconnect shows with the next token or at the 30 s idle limit.

## 3. The hub

There is one hub per installation: the Durable Object `NodeHub` on Cloudflare, or an object in the server process.

| State | Kept in | Notes |
|---|---|---|
| Connector socket | the platform | At most one. A new connection replaces the old one |
| Node info, inventory, latest metrics | hub storage | |
| Pause, and an unload that is still owed | hub storage | Survives a restart |
| Model operations | hub storage | Kept 24 h after they end; progress only in memory |
| Queue, running requests, rate windows | memory | Lost at a restart |

**Limits.** All are constants in `apps/worker/src/hub/config.ts`; see [configuration](configuration.md#6-fixed-limits).

**Presence** is computed when somebody asks: a socket is open, has said `hello`, and its last ping is less than 60 s old. No timer
runs, so the Durable Object can sleep.

**Timers.** Limits of running requests use `setTimeout`. Deadlines that must fire while idle share the hub's one alarm.

**Queue.** Chats go before API requests. API keys take turns, and each key's own requests stay in order. One key can have 4 of
the 8 waiting places. Two busy keys can fill all places, and then a chat gets `queue_full`.

**Several requests at once.** The PC says in `hello` how many it can run (`PARALLEL_REQUESTS`, default 1, at most 8). Requests run
together only when they use the same model and context length. For any other one, Ollama would wait for all running answers and
load again. A request that does not fit holds back those behind it, so each gets its turn.

**Pause.** New and waiting requests get `node_paused`, running ones finish, then the hub sends `model.unload_all`. It remembers the
unload until the connector confirms it, also across a lost connection.

**Quota.** The app checks the monthly quota before a request and the hub counts tokens after it. Accepted requests can exceed the
quota by about (requests at once + 4 waiting) × (context length + longest answer): 25,600 tokens with the defaults.

**Clients that do not read.** Unread text waits in the hub's memory. Above 4 MB for one answer, or 32 MB for all, the hub cuts off
the client with the most, stops the PC, and logs the request as `cancelled`.

**Metrics.** The connector reports every 30 s. The hub keeps only the latest report (ADR-020).

### What happens at the same time

The order of two events is not fixed. This holds in every order, and tests cover it (`test/together.test.ts` in the Worker and
the connector):

| Together | Result |
|---|---|
| Pause and requests | Running ones finish, all others get `node_paused`. The unload comes after the last one |
| Pause and a model load | The load is refused, or sent before the unload and stopped by the connector |
| Resume right after a pause | Requests run at once. A late answer to the unload changes nothing |
| A new connector and requests | Running ones fail with `NODE_DISCONNECTED`, waiting ones run on the new connector |
| The connection is lost | Running and waiting requests and all model operations fail |
| A cancel and the last token | One end and one log row, which says what the client got |
| The same model operation several times | One operation with one id |
| Cancel of a model operation and its result | The PC's answer counts |
| Delete or unload, and an answer of that model | The PC waits about 15 s for the answer, then the operation fails |
| A key is revoked or deleted, and its requests | Accepted ones finish, waiting ones too. The next one gets 401 |
| Two messages in one chat | Both are stored and answered |
| An edit, and another message in that chat | The edit gets 409 and changes nothing, unless it was first |
| Two new answers for the same old one | The first takes its place, the second is not stored |

## 4. Model management

1. The web app asks for an operation (download, delete, load, unload). The app passes it to the hub and answers 202 with an
   `opId`.
2. The hub sends the frame to the connector, which calls Ollama and reports progress at most twice a second.
3. When it ends, the connector sends the new list of models first and the result after it.
4. The web app polls `GET /api/ops/:opId` every second. The app then updates the `models` table.

The connector runs one model operation at a time; requests go on meanwhile.

**Inventory sync.** The list of installed models comes from the PC.
The owner's settings for a model (exposed, limits, system prompt) stay in the database, also when the model is deleted.

## 5. Chat

`POST /api/conversations/:id/messages` stores the owner's message, builds the prompt, and starts a request with priority. The hub
stores the answer when it ends, however it ends.

**Which settings count:** the request, then the preset, then the model.

**Building the prompt** (`services/context.ts`):

1. Budget = context length − the longest answer (at most half the context) − 256 tokens.
2. The system prompt is always included and counts towards the budget.
3. Messages are added from the newest back, until one does not fit or there are 200. A token is estimated as 4 bytes.
4. The last message is always sent, even when it does not fit. Ollama then cuts it.
5. Partial answers are included. Empty answers and reasoning are not. A cut chat never starts with an answer.
6. When something was left out, the answer is marked `truncated` and the web app says so.

**Title.** The first words of the first message, until the hub has asked the model for a short title after the first complete
answer. A title the owner typed stays.

## 6. Structure of the code

```
apps/worker/src/
  routes/         HTTP only: validate, call a service, build the response
  middleware/     request id, security headers, errors, sessions, API keys, CSRF
  services/       business logic; gets interfaces (ports.ts), knows neither Hono nor Cloudflare
  repositories/   Drizzle queries, one module per group of tables
  adapters/       hub client, crypto, clock, ids
  hub/            hub.ts (logic), platform.ts (what it needs), NodeHub.ts (the Durable Object around it)
  openai/         request schema and error mapping of /v1
  db/schema.ts    all tables
```

**The rule:** `routes → services → repositories and adapters`.

**What only Cloudflare has** is in a few files: `index.ts`, `app.ts`, `env.ts`, `scheduled.ts`, `hub/NodeHub.ts`, and `hub.ts`,
`hub-client.ts` and `cloudflare-visit.ts` in `adapters/`. Everything else also runs in plain Node. `pnpm typecheck` compiles it
without Cloudflare's types (`apps/worker/tsconfig.shared.json`).

| Shared part | Gets from its platform |
|---|---|
| `buildApp` | Checked settings, a connection to the hub, the answer to a connector's upgrade, and per request the visitor's address, the site's origin and whether it came over https (`Visit`) |
| `Hub` | Sockets, storage with one alarm, background work, the database, the node token |
| `cleanUp` | A caller, once a day |

Shared code never reads a header of a certain platform. On another platform, the visitor could have written it.

## 7. Failure modes

| Situation | Client sees |
|---|---|
| PC off or connector not connected | 503 `node_offline`, at once |
| Paused | 503 `node_paused` |
| Queue full | 503 `queue_full`, `Retry-After: 10` |
| The key already has 4 waiting requests | 429 `key_queue_full`, `Retry-After: 10` |
| Waited more than 60 s | 503 `queue_timeout` |
| Over the key's rate limit | 429 `rate_limited`, `Retry-After` |
| Monthly quota used up | 429 `quota_exceeded` |
| Model not installed or not exposed | 404 `model_not_found` |
| Connection to the PC lost during an answer | 502 `node_disconnected`, or an error event when streaming |
| Ollama fails | 502 `engine_error` with a fixed message |
| No first token within 120 s, 30 s of silence, or 10 minutes in total | 504 `timeout`, or an error event |
| The client leaves | Nothing. Logged as `cancelled` |
| Database not available | 503 `storage_unavailable` |
| A bad frame from the connector | The hub closes the socket with 4400, the connector connects again |

Once a stream has started with status 200, an error is its last event. The full list is in the
[API reference](api.md#v1-error-format-and-codes).

## 8. Deployment on Cloudflare

- Steps: [deploy on Cloudflare](../guides/deploy-cloudflare.md)
- Set up and use a private copy with the Update and Deploy buttons: [operate](../guides/operate.md#a-private-copy-on-github)
- The secret and variables that the workflows need: [configuration §5](configuration.md#5-private-copy-on-github)


- One Worker, `llm-hub`, at `https://llm-hub.<account>.workers.dev`. Preview addresses are off.
- **Bindings** (`apps/worker/wrangler.jsonc`): `DB` (D1), `NODE_HUB` (Durable Object), `ASSETS` (web app files).
- **No database id in the repository.** Wrangler finds the database by its name, `llm-hub`. Create it before the first deployment,
  or wrangler makes a new, empty one. Cloudflare does not document this lookup: check it before a new major version of wrangler
  (seen with 4.173.1).
- **Cron trigger** at 03:00 UTC: the [retention](data-model.md#retention) cleanup.
- **Workflows** run only by hand, only on `main`, and only in a private repository, because their logs show the site's address:

| Workflow | Does |
|---|---|
| `ci.yml` | Checks every push: `quality` (Cloudflare path and everything shared) and `container` (server, image and proxy) |
| `update.yml` | Merges a new public version into the branch `update` of a private copy, starts `ci.yml` there and waits for it, then moves `main`. Never deploys |
| `deploy.yml` | Runs all checks, applies waiting migrations, deploys, and checks the live site |

**Migrations are applied just before the new code is live.** So the old version has to work with them: a migration only adds. Remove
something one deployment after nothing uses it. A column counts as used while it is in `schema.ts`, because Drizzle names every
column in an `INSERT`.

## 9. The container path

> **Status: partial.** Built and tested on a PC with certificates that Caddy made itself. Not tried: a cloud, a real domain name,
> real ARM hardware. The security audit (13.9) is open.

Steps: [deploy as a container](../guides/deploy-container.md). The same app runs in one Node process.

| Piece | Cloudflare | Container |
|---|---|---|
| Web app, routes, services, repositories, protocol, connector | shared | shared, unchanged |
| Start and settings | Worker entry, bindings, secrets | Node server, environment variables |
| Hub | Durable Object | An object in the process |
| Database | D1 | SQLite file, same tables and migrations |
| Web app files | Workers Static Assets | From memory, same headers |
| HTTPS and visitor's address | Cloudflare | Caddy in front |
| Daily cleanup | Cron trigger | Timer, also one minute after each start |
| Copies | Many Workers, one hub | Exactly one |

**The server** (`apps/server`)

- `pnpm build` puts the program, the web app and the migrations into `apps/server/dist/`. `node dist/main.cjs` starts it.
- **Wrong settings** end the program with code 1. It names them without their values.
- **One server per database.** A lock on a file next to the database keeps a second one out. A new server waits 10 s for the old one.
- **Stopping** (`SIGTERM`): no new connections, running answers end with an error, background work finishes, the database closes. This
  takes at most about 5 s.
- **An error that nobody caught** is logged as `server.crashed` and ends the process. Docker starts it again.
- **Commands:** the same program with `admin-create`, `backup` or `restore <file>`.

**The hub on Node** (`apps/server/src/hub`)

- A Durable Object lets no other event in while it waits for its storage, and Node does not work that way. So each event gets a turn
  of the event loop of its own, and storage answers at once. **A handler must not wait for anything slower,** such as the network,
  between reading and changing state.
- Storage is the table `hub_state` in the database file.

**Image and proxy** (`infra/server`)

- Two containers. Only Caddy has open ports (80 and 443). The app is in an internal network without a way to the internet.
- The image is about 370 MB, for x86 and ARM. Everything is built inside it.
- Caddy gets and renews the certificate, writes the visitor's address, and compresses only the web app's files. HTTP/3 is off.
- While the app is away, Caddy answers 502.

### Tests

Both paths have to pass the same tests, and new test files take part by themselves.

| Tests | Cloudflare | Container |
|---|---|---|
| `apps/worker/test/`: routes, services, hub | In Cloudflare's runtime with D1 | In Node with an SQLite file |
| `apps/worker/contract/`: a running llm-hub from outside, with the OpenAI SDK and the real connector program | The real Worker | The built program behind a small proxy |
| `apps/server/test/image/`: a whole installation | — | Image, Caddy and volumes. Needs Docker: `pnpm --filter @llm-hub/server test:image` |
