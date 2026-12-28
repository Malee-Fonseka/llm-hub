# Connector protocol (version 1)

**For** contributors. **Answers:** what the connector on the PC and the hub say to each other, and how the app talks to the hub.

> **Status:** describes what is built. The source of truth is `packages/protocol`: zod schemas that both sides use for every frame they
> send or receive.

## 1. Transport and authentication

- The connector opens `wss://<site>/node/connect` (in development `ws://localhost:8787/node/connect`).
- Headers: `Authorization: Bearer <NODE_TOKEN>` and `X-Protocol-Version: 1`.
- The app checks the token and removes the header before the hub sees the request. The hub closes an unsupported version with `4426`.
- **One connector at a time.** A new connection replaces the old one, which is closed with `4000`.
- Frames are UTF-8 JSON text, at most **1 MiB**. A larger one closes with `4413`; in the container, one above 2 MiB closes with `1009`.

## 2. Liveness

- The connector sends the text `ping` every 20 s and gets `pong`. On Cloudflare the runtime answers, so the hub can sleep.
- The PC is **online** when its socket is open, it has said `hello`, and its last ping is less than 60 s old.
- Without a `pong` for 45 s, the connector closes the socket and connects again.
- `hello` has to be the first frame, within 10 s (`4408`). Another first frame, a second `hello` or a binary frame closes with `4400`.

## 3. Reconnection

- Waits 1 s, then twice as long each time up to 60 s, with a random part. Starts again at 1 s after 60 s of stable connection.
- **Ends with an error** on `4401`, `4426`, HTTP 401 and HTTP 403, so that Docker shows the problem. Other HTTP answers are tried again.
- **Waits without reconnecting** on `4000`, or two connectors would replace each other for ever. Restart it to connect again.
- Without a `hello.ack` within 15 s, it connects again.
- When the connection is lost, the connector stops all work and the hub fails all running requests. **Nothing is resumed.**

## 4. Envelope

```ts
type Frame = {
  v: 1;              // protocol version
  type: string;      // see the catalogue
  id?: string;       // request id or operation id (a UUID)
  ts: number;        // sender's clock, epoch ms, for diagnosis only
  payload: unknown;  // checked per type
};
```

- An unknown `type` is logged and ignored. A known one with a bad payload closes with `4400`, and so does bad JSON.
- Unknown fields in a payload are dropped, so new optional fields do not need a new version.
- Durations are whole milliseconds. Error messages about bad frames name the field, never the value.

## 5. Message catalogue

### Connector → hub

| Type | id | Payload | When |
|---|---|---|---|
| `hello` | — | `{ nodeId, connectorVersion, engine: {name, version}, gpu?: {name, vramTotalMb}, maxConcurrency? }` | First frame |
| `node.inventory` | — | `{ models: [{ name, sizeBytes, family?, parameterSize?, quantization?, contextLength?, capabilities?, modifiedAt }] }` | After `hello`, and with each model operation |
| `node.metrics` | — | `{ gpu?: {utilPct?, vramUsedMb?, vramTotalMb?, tempC?, powerW?}, loaded: [{name, vramMb, expiresAt?}] }` | Every 30 s |
| `inference.delta` | request | `{ content?, reasoning? }` | Per piece of an answer, collected for up to 50 ms |
| `inference.done` | request | `{ finishReason: "stop"\|"length"\|"cancelled", usage, timings }` | The end of an answer |
| `inference.error` | request | `{ code, message, retryable }` | Ollama failed |
| `op.progress` | operation | `{ status, completed?, total? }` | At most twice a second |
| `op.result` | operation | `{ ok: true }` or `{ ok: false, code, message }` | The end of an operation |

### Hub → connector

This list is everything that the cloud side can ask of the PC.

| Type | id | Payload | Asks for |
|---|---|---|---|
| `hello.ack` | — | `{ hubTime, config: { metricsIntervalMs, maxConcurrency } }` | Nothing: the answer to `hello` |
| `inference.request` | request | `{ model, messages, options, keepAlive }` | An answer. `options` has `maxTokens`, `numCtx` and the settings of the [API](api.md) |
| `inference.cancel` | request | `{ reason: "client_disconnected"\|"timeout"\|"paused" }` | Stop it |
| `model.pull` | operation | `{ name }` | Download a model |
| `model.delete` | operation | `{ name }` | Delete it |
| `model.load` | operation | `{ name, keepAlive, numCtx? }` | Load it into memory |
| `model.unload` | operation | `{ name }` | Free its memory |
| `model.unload_all` | operation | `{}` | Free all memory, for a pause |
| `op.cancel` | operation | `{}` | Stop this operation |
| `node.refresh` | — | `{}` | A new list of models and new metrics |

### Internal error codes

`NODE_OFFLINE`, `NODE_PAUSED`, `NODE_DISCONNECTED`, `QUEUE_FULL`, `KEY_QUEUE_FULL`, `QUEUE_TIMEOUT`, `RATE_LIMITED`, `MODEL_NOT_FOUND`,
`ENGINE_ERROR`, `ENGINE_OOM`, `TIMEOUT_FIRST_TOKEN`, `TIMEOUT_IDLE`, `TIMEOUT_MAX_DURATION`, `CANCELLED`, `PROTOCOL_ERROR`, `OP_FAILED`.
What clients see instead: [API reference](api.md#v1-error-format-and-codes).

### Close codes

| Code | Meaning | The connector |
|---|---|---|
| 1000 | Normal | connects again |
| 1001 | The server stops (container only) | connects again |
| 4000 | Replaced by a newer connector | keeps running, does not connect |
| 4400 | Protocol error | connects again |
| 4401 | Wrong token, or the token was changed meanwhile | ends with an error |
| 4408 | No `hello` in time | connects again |
| 4413 | Frame too large | connects again |
| 4426 | Protocol version not supported | ends with an error |

## 6. Inference

The connector sends `POST /api/chat` to Ollama, with `stream: true`, and turns each line into a frame.

| Ollama | Frame |
|---|---|
| `message.content` | `content` |
| `message.thinking` | `reasoning` |
| `done_reason: "length"` | `finishReason: "length"` |
| Durations in nanoseconds | Milliseconds |
| 404 | `MODEL_NOT_FOUND` |
| "out of memory" | `ENGINE_OOM` |
| Other errors, bad lines, or an end without `done: true` | `ENGINE_ERROR`, message at most 300 characters |

- **Cancel:** the call to Ollama is aborted, and `inference.done` says `cancelled`. The hub ignores late frames of an ended request.
- **Thinking:** a model can think even when `think` is not sent, so the hub sends it explicitly. Thinking counts against the longest answer.
- `keepAlive` of `-1` and `0` go to Ollama as numbers, because it refuses the text `"-1"`.
- A repeated request id is ignored.

## 7. Model operations

| Frame | Ollama |
|---|---|
| `model.pull` | `POST /api/pull` |
| `model.delete` | Unload, then `DELETE /api/delete` |
| `model.load` | `POST /api/generate` with an empty prompt and `num_ctx` |
| `model.unload` | `POST /api/generate` with `keep_alive: 0`, until `/api/ps` does not list it |
| `model.unload_all` | The same for every loaded model |
| Inventory | `GET /api/tags`, and `POST /api/show` per model (cached) |

- **One at a time,** in order. Requests go on meanwhile. The new list of models is sent before the `op.result`.
- **`model.unload_all`** does not wait in that queue. It stops a running load and drops waiting ones.
- **Cancel** stops a running operation or drops a waiting one: `CANCELLED`.
- **A lost connection** stops the running one and drops the rest. Ollama keeps the parts of a download, and pulling again continues it.
- **Failures:** `OP_FAILED` when Ollama says nothing for 5 minutes, when a model is still in use after about 15 s, or when a download comes
  from a place that the PC does not allow ([security §12](security.md#12-the-pc-side)).
- **Limits:** 20 waiting operations, 5 `model.unload_all`, 16 running requests. More is answered with `QUEUE_FULL`.

## 8. Metrics

Sent right after `hello.ack`, every 30 s, on `node.refresh`, and with each operation.

- **GPU:** `nvidia-smi`, without a shell and with a 5 s limit. Only the first card is read. A value that is not a number is left out. If the
  tool is missing, `gpu` is absent.
- **Loaded models:** `GET /api/ps`. A model that is kept loaded has an `expiresAt` far in the future.

## 9. App ⇄ hub

Not reachable from the internet. On Cloudflare these are requests to the Durable Object, in the container calls inside the process.

| Method and path | Does |
|---|---|
| `GET /connect` | Takes the connector's socket, with the hash of the checked token |
| `POST /enqueue` | Starts a request. Returns the client's finished response, or a refusal |
| `POST /cancel` | The client left before its response started |
| `GET /state` | Everything for `GET /api/node` and the list of models |
| `POST /pause`, `POST /resume` | |
| `POST /ops`, `GET /ops`, `GET /ops/:opId`, `POST /ops/:opId/cancel` | Model operations |

**`/enqueue` refuses in this order,** and the app logs the refusal:

| Status | Code | When |
|---|---|---|
| 400 | `PROTOCOL_ERROR` | Bad body |
| 409 | `PROTOCOL_ERROR` | The request id is already in use |
| 503 | `NODE_OFFLINE` | No connector is online |
| 503 | `NODE_PAUSED` | |
| 429 | `RATE_LIMITED` | The key's requests per minute. Only accepted ones count |
| 429 | `KEY_QUEUE_FULL` | The key has 4 requests waiting |
| 503 | `QUEUE_FULL` | 8 requests are waiting |

After that the hub owns the request, with its log row (`logged: true` in an error says so).

**`output` chooses the format:**

| Format | Response | Starts |
|---|---|---|
| `openai-sse` | OpenAI chunks | At the first token |
| `openai-json` | One OpenAI answer | At the end |
| `chat` | The web app's [chat stream](api.md#spa-chat-sse-format) | At once |
| `events` | The hub's own events, for titles and tests | At once |

**`record`** has the facts that only the app knows (key, application, source, chat). With it, the hub writes the log row, the monthly usage
and the answer of a chat in one batch. If the hub restarts before that, the answer is lost.

## 10. Versioning

New optional fields and new frame types keep version 1. A breaking change becomes version 2, and the hub may support both for a while.
