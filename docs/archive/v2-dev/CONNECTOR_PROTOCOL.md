> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Connector ⇄ NodeHub protocol (v1)

> **Describes what is built today.** Planned changes are in [ROADMAP.md](ROADMAP.md) and come before this
> document; each task updates it. [What counts when](INDEX.md).

All schemas live in `packages/protocol` as zod schemas; both sides **must** parse every incoming frame
with them (`parseConnectorFrame` in the hub, `parseHubFrame` in the connector) and build every outgoing
one with the encoders. **The package is the source of truth** (since task 1.1); this document is the
human-readable spec, kept in step with it.

## 1. Transport and authentication

- The connector opens `wss://<worker-host>/node/connect` (local: `ws://localhost:8787/node/connect`).
- Header `Authorization: Bearer <NODE_TOKEN>`. (The connector uses the `ws` npm package, which allows
  custom headers; browser-style WebSocket clients do not.)
- Header `X-Protocol-Version: 1`. The hub rejects unsupported versions with close code `4426`
  (it accepts the socket first, then closes it; API §3).
- The Worker validates the token before forwarding the upgrade to the hub, and strips the
  `Authorization` header from what it forwards. The hub accepts the socket
  with `ctx.acceptWebSocket(ws, ["connector"])` (Hibernation API).
- One connector at a time. A new authenticated connection replaces the existing one; the old socket is
  closed with `4000 replaced`.
- Text frames only, UTF-8 JSON. Max frame size enforced by the runtime is 32 MiB; the protocol
  limits frames to **1 MiB** (validate before sending; reject larger with `4413`). In the container (ARCH §9) the runtime's
  limit is 2 MiB, and a larger frame closes with `1009`: reconnect.

## 2. Liveness

- **Ping/pong without waking the hub:** the hub calls
  `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))`.
  The connector sends the literal text `ping` every **20 s**. The runtime replies `pong` and records
  the time; the hub reads it with `ctx.getWebSocketAutoResponseTimestamp(ws)`.
- Hub: node is **online** if an open connector socket exists, it has sent `hello`, and the last
  auto-response (or the connect itself, before the first `ping`) is < **60 s** old (computed on
  read; no timers).
- The first frame must be `hello`. Any other frame before it, or a second `hello`, closes the
  socket with `4400`; so does a binary frame. The `hello` deadline (10 s, `4408`) is a DO alarm.
- Connector: if no `pong` within **45 s** of a `ping`, it closes the socket and reconnects.
- `ping`/`pong` are the only non-JSON frames.

## 3. Reconnection (connector)

Exponential backoff with full jitter: base 1 s, factor 2, cap 60 s; reset after a connection has been
stable for 60 s. Do not reconnect on close codes `4401` (bad token) or `4426` (version) — log and exit
non-zero so Docker's restart policy surfaces the problem. The same applies when the upgrade itself
is answered with HTTP `401` (the Worker's token check) or `403` (`https_required`); other HTTP
answers (for example `404` before the route is deployed, or `5xx`) are retried with backoff.

On `4000` (replaced by a newer connector) the connector stays running but does not reconnect, and
logs a reminder every hour; restart it to reconnect. Exiting would make Docker restart it, and the
two connectors would keep replacing each other ([BACKLOG](../v1/BACKLOG.md) D1).

If no `hello.ack` arrives within 15 s of opening, the connector closes the socket and reconnects.

On disconnect, the connector aborts all in-flight engine calls. The hub fails all in-flight requests
with `NODE_DISCONNECTED`. **There is no resume**; clients retry.

## 4. Envelope

```ts
type Frame = {
  v: 1;                 // protocol version
  type: string;         // message type (catalogue below)
  id?: string;          // correlation id: requestId for inference, opId for ops
  ts: number;           // sender clock, epoch ms (diagnostics only)
  payload: unknown;     // validated per type
};
```

Unknown `type` → receiver logs and ignores (forward compatibility). Known `type` with invalid
payload → receiver closes with `4400 protocol_error`.

Rules for every frame:
- Bad JSON, a bad envelope or `v ≠ 1` also close with `4400`; over 1 MiB closes with `4413`.
- `id` is a UUID. Types listed with an id below must carry one; the others must not.
- Timestamps (`ts`, `hubTime`, `modifiedAt`, `expiresAt`) are UTC epoch milliseconds, durations are
  whole milliseconds. The connector converts Ollama's ISO dates and nanoseconds.
- Unknown fields inside a payload are dropped, not rejected, so additive changes keep `v: 1` (§10).
- Validation errors report only the field path and the problem, never the received value.

## 5. Message catalogue

### Connector → Hub

| type | id | payload | When |
|---|---|---|---|
| `hello` | — | `{ nodeId, connectorVersion, engine: {name:"ollama", version}, gpu?: {name, vramTotalMb}, maxConcurrency? }`. `maxConcurrency`: how many requests the PC can run at once, from 1; without it, 1 | First frame after open (must arrive within 10 s or hub closes `4408`) |
| `node.inventory` | — | `{ models: [{ name, sizeBytes, family?, parameterSize?, quantization?, contextLength?, capabilities?: string[], modifiedAt }] }` | After `hello`, and with any model op (§7) |
| `node.metrics` | — | `{ gpu?: {utilPct?, vramUsedMb?, vramTotalMb?, tempC?, powerW?}, loaded: [{name, vramMb, expiresAt?}] }` (every GPU field optional, §8) | Every 30 s |
| `inference.delta` | requestId | `{ content?: string, reasoning?: string }`, at least one non-empty | Per engine chunk (connector may coalesce chunks for ≤ 50 ms to reduce frames) |
| `inference.done` | requestId | `{ finishReason: "stop"|"length"|"cancelled", usage: {promptTokens, completionTokens}, timings: {loadMs?, promptEvalMs?, evalMs?, totalMs} }` | Generation finished or cancelled |
| `inference.error` | requestId | `{ code: InternalCode, message, retryable: boolean }` | Engine/model failure |
| `op.progress` | opId | `{ status: string, completed?: number, total?: number }` | During long ops (pull) — at most 2/s |
| `op.result` | opId | `{ ok: true } \| { ok: false, code: InternalCode, message }` | Op finished |

### Hub → Connector

| type | id | payload | When |
|---|---|---|---|
| `hello.ack` | — | `{ hubTime, config: { metricsIntervalMs, maxConcurrency } }`. `maxConcurrency`: what the hub uses of the offer, at most 8 | Reply to `hello` |
| `inference.request` | requestId | `{ model, messages: [{role, content}] (1–200), options: {temperature?, topP?, maxTokens, stop?, seed?, presencePenalty?, frequencyPenalty?, numCtx, think?: boolean}, keepAlive: string }`. Option ranges as in API §1; `maxTokens` and `numCtx` ≤ 131,072; `stop` is an array of ≤ 4; `keepAlive` is `-1`, `0` or a number with `s`/`m`/`h` | Request dequeued |
| `inference.cancel` | requestId | `{ reason: "client_disconnected"|"timeout"|"paused" }` | Cancel in-flight |
| `model.pull` | opId | `{ name }` | |
| `model.delete` | opId | `{ name }` | |
| `model.load` | opId | `{ name, keepAlive, numCtx? }` | Warm a model. `numCtx` is the context length its requests use |
| `model.unload` | opId | `{ name }` | |
| `model.unload_all` | opId | `{}` | On pause |
| `op.cancel` | opId of the op to stop | `{}` | Stop a running or waiting op |
| `node.refresh` | — | `{}` | Ask for fresh `node.inventory` + `node.metrics` |

### Internal error codes (`InternalCode`)
`NODE_OFFLINE`, `NODE_PAUSED`, `NODE_DISCONNECTED`, `QUEUE_FULL`, `KEY_QUEUE_FULL`, `QUEUE_TIMEOUT`, `RATE_LIMITED`,
`MODEL_NOT_FOUND`, `ENGINE_ERROR`, `ENGINE_OOM`, `TIMEOUT_FIRST_TOKEN`, `TIMEOUT_IDLE`,
`TIMEOUT_MAX_DURATION`, `CANCELLED`, `PROTOCOL_ERROR`, `OP_FAILED`.
Mapping to public API codes is in API.md.

### Close codes
| Code | Meaning | Connector action |
|---|---|---|
| 1000 | normal | reconnect |
| 1001 | the server stops (container only) | reconnect |
| 4000 | replaced by a newer connection | stay running, do not reconnect (§3, D1) |
| 4400 | protocol error | reconnect with backoff, log loudly |
| 4401 | unauthorized, also when the token was changed while connected | exit non-zero |
| 4408 | `hello` timeout | reconnect |
| 4413 | frame too large | reconnect, log |
| 4426 | protocol version unsupported | exit non-zero |

The hub answers the connector's close with the same code (the runtime does not do it by itself). The
connector waits for that answer for at most 1 s, then drops the socket, so it stops quickly on
`SIGTERM` in any case.

## 6. Inference sequence

```mermaid
sequenceDiagram
  participant H as NodeHub
  participant C as Connector
  participant O as Ollama
  H->>C: inference.request {id, model, messages, options, keepAlive}
  C->>O: POST /api/chat {model, messages, stream:true, options:{num_ctx, temperature, …}, keep_alive, think}
  loop chunks
    O-->>C: {"message":{"content":"…","thinking":"…"},"done":false}
    C-->>H: inference.delta {content, reasoning}
  end
  O-->>C: {"done":true,"done_reason":"stop","prompt_eval_count":…,"eval_count":…,"load_duration":…,"prompt_eval_duration":…,"eval_duration":…,"total_duration":…}
  C-->>H: inference.done {finishReason, usage, timings(ms)}
```

- Ollama durations are nanoseconds; the connector converts to ms.
- `done_reason: "length"` → `finishReason: "length"`.
- Cancellation: on `inference.cancel` the connector calls `abort()` on the request's
  AbortController and sends `inference.done {finishReason:"cancelled"}` with any counts it has (zeros
  if unknown). Late frames for an unknown id are ignored by the hub.
- Ollama HTTP errors → `inference.error`: 404 model → `MODEL_NOT_FOUND`; messages containing
  "out of memory"/CUDA OOM → `ENGINE_OOM`; other → `ENGINE_ERROR` (message truncated to 300 chars).
  The same mapping applies to an `{"error": "…"}` line in the middle of a stream. An unreachable
  engine is `ENGINE_ERROR` with `retryable: true`.
- A line that is not JSON, has an unexpected shape, or is over 1 MiB fails the request with
  `ENGINE_ERROR` ([BACKLOG](../v1/BACKLOG.md) D10); so does a stream that ends without the `done: true` line.
- `message.thinking` → `reasoning`, `message.content` → `content`; empty chunks are not sent.
  `think` is sent only when the hub sets it. Checked with `qwen3:1.7b` on Ollama 0.40.22: with
  `think` unset the model still thinks (reasoning arrives in `thinking`, never as `<think>` tags in
  `content`), and thinking tokens count against `num_predict`.
- `keep_alive`: `"-1"` and `"0"` are sent as the numbers `-1` and `0`; Ollama rejects the string
  `"-1"` (HTTP 400, "missing unit in duration"). Other values (`30s`, `5m`, `1h`) go as strings.
- A duplicate `requestId` while the first is still running is logged and ignored; a cancel for an
  unknown id is ignored (usually it crossed the request's `done`). On disconnect the connector
  aborts every request and sends nothing.

## 7. Model ops mapping (OllamaAdapter)

| Frame | Ollama call |
|---|---|
| `model.pull` | `POST /api/pull {model, stream:true}` → progress lines → `op.progress` |
| `model.delete` | unload as below, then `DELETE /api/delete {model}` |
| `model.load` | `POST /api/generate {model, prompt:"", keep_alive, options:{num_ctx}}` (empty prompt loads the model) |
| `model.unload` | `POST /api/generate {model, prompt:"", keep_alive:0}`, until `/api/ps` does not list it |
| `model.unload_all` | `GET /api/ps` then unload each, until `/api/ps` lists none (at most about 15 s) |
| inventory | `GET /api/tags` + `POST /api/show {model}` per model (cache by `digest`) |
| loaded models | `GET /api/ps` |

**One at a time (as built in 5.1).** Pull, delete, load and unload wait for each other in a local FIFO;
requests and chats go on meanwhile. Each op that ran sends fresh inventory and metrics **first** and its
one `op.result` after them, so a hub that sees "done" already has the new model list.

- **Pause:** `model.unload_all` does not wait in the FIFO, so a long download cannot delay it. It first
  stops a running load and drops waiting ones (`CANCELLED`), then answers `op.result { ok: true }` once
  the memory is free, then sends fresh inventory and metrics. Two at the same time do no harm.
- **Cancel:** `op.cancel` aborts the running op or drops a waiting one → `CANCELLED`. Unknown or ended
  ids are ignored.
- **Disconnect:** the running op is aborted, waiting ones are dropped, and nothing is answered: the hub
  marks them failed itself. Ollama keeps the parts of a stopped download, and pulling the same model
  again continues it.
- **Progress:** `completed` and `total` are the sums over the model's files reported so far (Ollama
  reports each file by itself), so `total` can still grow a little.
- **Failures:** `MODEL_NOT_FOUND` and `ENGINE_OOM` keep their code; everything else is `OP_FAILED`. An op
  fails when Ollama says nothing for 5 minutes. A model in use cannot be unloaded or deleted: after
  about 15 s the op fails.
- **Names:** a bad model name is a protocol error (§4, close `4400`) and never reaches an op.
- **Sources:** a pull from a place that the PC does not allow ends as `OP_FAILED` with the reason, and Ollama is not
  asked (SECURITY §12).
- **Limits:** more than 20 waiting ops, or 5 `model.unload_all` at once, are answered with `QUEUE_FULL`; so is an
  `inference.request` while 16 run. The hub stays far below that.
- **Context length:** without `numCtx` a load uses Ollama's default, and the first request with another
  context length loads the model again.

Inventory details (as built in 1.4):
- `contextLength` is `model_info["<general.architecture>.context_length"]`; `capabilities` and the
  `details` fields are trimmed to the frame limits; `modified_at` (ISO) → epoch ms.
- If `/api/show` fails for a model, the model is still listed without `contextLength` /
  `capabilities` and the lookup is retried next time (failures are not cached).
- A model whose name does not match SECURITY §12 is left out with a warning, so one bad name cannot
  make the whole frame invalid.
- If `/api/tags` fails (Ollama not up yet), the inventory is retried on every metrics tick until one
  is sent.

## 8. Metrics collection (connector)

Right after `hello.ack` (so the dashboard has readings at once), then every `metricsIntervalMs`
(default 30 s, between 5 s and 1 h); also on `node.refresh` and with each op. After a reconnect or a `node.refresh`
the next one waits until 5 s after the last; an op does not wait, because ops run one after another. If a collection is running then, one more
follows, since the first may have read old values. A tick is skipped while the previous collection is still
running; the timer stops on disconnect.
- GPU: `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits`
  run without a shell, 5 s timeout. Only the first GPU line is used. Any field that is not a number
  in range (`[N/A]`, `[Not Supported]`) is omitted. If `nvidia-smi` is missing, times out or prints
  nothing usable, `gpu` is absent (warned once, not every tick). `hello` carries
  `gpu: { name, vramTotalMb }` from the same query when both are known.
- Loaded models: `GET /api/ps` (`size_vram` → MB, `expires_at` → epoch ms). If it fails,
  `loaded` is sent empty. A model kept with `keep_alive: -1` has a far-future `expiresAt` (Ollama
  0.40.22 reports about 293 years ahead, e.g. year 2319): treat anything over a year ahead as
  "kept loaded".

## 9. Worker ⇄ NodeHub internal API (DO `fetch`)

Called only by the Worker through the DO stub (`env.NODE_HUB.get(env.NODE_HUB.idFromName("primary"))`).
Not reachable from the internet. Bodies are JSON validated with `packages/protocol` schemas.

| Method & path | Body | Response |
|---|---|---|
| `GET /connect` (upgrade) | Header `x-node-token-hash` | 101; Worker has already checked the token. The hash is kept with the socket: when NodeHub starts and it is not the one of `NODE_TOKEN`, the socket is closed with 4401 (SECURITY §6) |
| `POST /enqueue` | `{ requestId, priority: "interactive"|"api", apiKeyId?, rpmLimit?, model, messages, options, keepAlive, output, record?, timeouts? }` | The finished client response in the `output` format, which the Worker passes through unchanged, or 4xx/5xx JSON `{code, message, retryAfterSec?, logged}` if it fails before the response starts (`logged`: the hub had accepted the request and already wrote its `record`, so the Worker must not log it again) |
| `POST /cancel` | `{ requestId }` | 204, also for an unknown id. The client went away before its response started |
| `GET /state` | — | `{ online, paused, nodeInfo, metrics, inventory, queue: {inFlight, waiting}, unloadPending }` |
| `POST /pause` / `POST /resume` | — | `{ paused, changed }` (`changed`: false when it was already so) |
| `POST /ops` | `{ kind: "pull"|"delete"|"unload", name }` or `{ kind: "load", name, keepAlive, numCtx }` | `{ opId }`, or a `hubRejection` (below) |
| `GET /ops` | — | `{ items: [op record] }`: the last 24 h, newest first |
| `GET /ops/:opId` | — | op record `{ opId, kind, target, status: "running"|"succeeded"|"failed", progress?, error?, startedAt, finishedAt? }`; 404 if unknown |
| `POST /ops/:opId/cancel` | — | 204, also when it has ended; 404 if unknown |

**Pause (as built in 4.2).** `/pause` stores `paused` and an owed unload, ends waiting requests with
`NODE_PAUSED`, and sends `model.unload_all` once nothing is running. The debt is paid only by
`op.result { ok: true }` for the newest `opId`. Until then the hub asks again after every `hello` and
when `/pause` is called again; after it, a reconnect does not unload anything. `/resume` drops it.

**Model operations (as built in 5.2).** The hub stores an op when it sends it and when it ends; progress
is only in memory (after an eviction the next `op.progress` brings it back).
- `/ops` is refused with 400 `PROTOCOL_ERROR` (bad body), 503 `NODE_OFFLINE`, 503 `NODE_PAUSED` (only a
  load), or 503 `QUEUE_FULL` (10 ops are open).
- Asking for what is already the newest open op of that model returns its `opId`.
- Cancel sends `op.cancel`; the op ends with the connector's answer (`failed`, `CANCELLED`).
- When the connection closes or is replaced, its open ops end as `failed` with `NODE_DISCONNECTED` (§7:
  the connector drops them). If the close never arrived, that happens at the next `hello` or when
  somebody asks. Only the first end of an op counts.
- The unload of a pause is not an op and is not listed.

**`/enqueue` checks and rejections (as built in 1.6).** In order, each a `hubRejection` before any
stream starts, with `logged: false` (the Worker logs them, DATA_MODEL `request_logs`):

| Status | `code` | When |
|---|---|---|
| 400 | `PROTOCOL_ERROR` | body not JSON or not an `enqueueBody` (message lists the bad paths) |
| 409 | `PROTOCOL_ERROR` | the `requestId` is already queued or running |
| 503 | `NODE_OFFLINE` | no open, hello'd, present connector (§2) |
| 503 | `NODE_PAUSED` | `paused` in DO storage |
| 429 | `RATE_LIMITED` | `apiKeyId` + `rpmLimit` set and the key's one-minute window is full; `retryAfterSec` = when a slot frees. Only accepted requests count |
| 429 | `KEY_QUEUE_FULL` | 4 requests with this `apiKeyId` already waiting; `retryAfterSec: 10` |
| 503 | `QUEUE_FULL` | 8 requests already waiting (not counting the running ones); `retryAfterSec: 10` |

The Worker turns a rejection into an `AppError` with the public code and status from API.md
(`openai/errors.ts` `publicError`), and `Retry-After` from `retryAfterSec`. A `PROTOCOL_ERROR`
rejection is a Worker bug: it becomes a plain 500 `internal` and is logged.

**Failure after acceptance, before the response starts** (`openai-*` only, which start at the first
token or at the end). The same JSON shape, with the public HTTP status of its code: e.g.
`QUEUE_TIMEOUT` 503, `TIMEOUT_*` 504, `MODEL_NOT_FOUND` 404, `ENGINE_*` and `NODE_DISCONNECTED` 502,
`CANCELLED` 499. A `PROTOCOL_ERROR` with 502 came from the connector and becomes `engine_error`.
`logged` is `true` when the request has a `record`: the hub writes the row, so the Worker does not.

**After acceptance.** Queue: interactive before api; interactive ones in order, api ones in turns by
`apiKeyId` (ARCH §3). As many run at once as `hello.ack` said, if they have the same
model and `numCtx` (ARCH §3). On dispatch the hub
emits `start { requestId, queueMs }` and sends `inference.request`; if that send fails the request
ends with `NODE_DISCONNECTED`. Timers (`timeouts` may only shorten them; the hub uses the smaller
of each value and its default): queue wait 60 s → `QUEUE_TIMEOUT` (retryable); dispatch → first
delta 120 s → `TIMEOUT_FIRST_TOKEN` (retryable); between deltas 30 s → `TIMEOUT_IDLE`; dispatch →
end 10 min → `TIMEOUT_MAX_DURATION`. A timer that fires on a dispatched request sends
`inference.cancel { reason: "timeout" }` first. `done` timings: `queueMs` = enqueue → dispatch,
`ttftMs` = dispatch → first delta, `totalMs` = enqueue → end, plus the engine's `loadMs` /
`evalMs`. An answer over 1 MB, thinking included, ends with `PROTOCOL_ERROR` and is cancelled like a timeout.
`inference.error` with `MODEL_NOT_FOUND` also sends `node.refresh`.

**Cancel and disconnect.** The client response stream's `cancel()`, the incoming request's `signal`
and `POST /cancel` all cancel. The Worker calls `/cancel` when the client leaves before the response
starts, because Cloudflare does not promise that the client's signal reaches a Durable Object. After that a
closed stream shows only when the hub writes to it, so a `chat` stream gets a comment every 0.5 s,
also while the request is queued. A
cancel that overtakes its `/enqueue` is remembered (the last 50 ids). A queued request is dropped, a dispatched one gets `inference.cancel
{ reason: "client_disconnected" }`; no terminal event is written (the client is gone). After a cancel
or timeout the slot is freed at once and the next request runs; the connector's late frames for the
old id are ignored. When a connector socket closes, requests sent on it end with
`NODE_DISCONNECTED` (retryable); queued requests end the same way unless a newer connector replaced
it (4000), in which case they wait for its `hello`, still bounded by the queue timer.

**`output`: what the hub sends back (ADR-015)**

| `format` | Other fields | Response | Starts |
|---|---|---|---|
| `events` | — | SSE of raw `HubEvent`s (the hub's own title requests and its tests) | at once |
| `openai-sse` | `publicModel`, `includeUsage` | `chat.completion.chunk` SSE (API §1) | at the first token |
| `openai-json` | `publicModel` | one `chat.completion` JSON | at the end |
| `chat` | `messageId`, `truncated` | SPA chat SSE (API §2) | at once |

**`record`: what the hub writes to D1 when the request ends.** `{ at, source, appId?, requestedModel,
chat? }`. One batch: the `request_logs` row, the `key_usage_monthly`
upsert when `apiKeyId` is set, and the assistant message when `chat` is set. Without `record` nothing
is written. For `chat` the hub collects the answer in memory until the request ends, however it ends; if
the hub restarts before that, the answer is lost. `chat` is `{ conversationId, messageId, replyTo,
replaces?, title? }`:
- `replyTo` is the owner's message. If it is gone (chat deleted, message edited), the answer is dropped,
  but the request is still logged.
- `replaces` is an older answer, deleted in the same batch. Without any new text it stays instead.
- `title` is the chat's automatic title. After a complete answer the hub queues a request of its own
  (priority `api`, source `system`) for a better one, and saves it if the title is still the same.

**`HubEvent` (the hub's internal event; every output format is encoded from it):**
```ts
| { type: "start";  requestId: string; queueMs: number }
| { type: "delta";  content?: string; reasoning?: string }
| { type: "done";   finishReason: "stop"|"length"|"cancelled";
                    usage: { promptTokens: number; completionTokens: number };
                    timings: { queueMs: number; ttftMs?: number; totalMs: number; loadMs?: number; evalMs?: number } }
| { type: "error";  code: InternalCode; message: string; retryable: boolean }
```
`ttftMs` is measured by the hub (dequeue → first delta). The stream always ends with exactly one
`done` or `error` event (as encoded by the format). If the Worker cancels the body stream, the hub
sends `inference.cancel`.

## 10. Versioning

- `v` in every frame and `X-Protocol-Version` on connect. Additive changes (new optional fields, new
  message types) keep `v: 1`. Breaking changes bump to `v: 2`; the hub may support both during a
  transition.
