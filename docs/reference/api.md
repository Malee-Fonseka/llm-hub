# HTTP API

**For** developers who call llm-hub, and contributors. **Answers:** which endpoints exist, what they accept and what they return.

> **Status:** everything here is built. `/v1` is a subset of the OpenAI API: chat completions and the list of models.

Base address: `https://llm-hub.<account>.workers.dev` on Cloudflare, `https://<your domain>` for the container,
`http://localhost:8787` in development.

| Prefix | Login | For |
|---|---|---|
| `/v1/*` | `Authorization: Bearer <api key>` | Scripts and apps (§1) |
| `/api/*` | Session cookie and CSRF rules | The web app only (§2) |
| `/node/connect` | `Authorization: Bearer <NODE_TOKEN>` | The connector (§3) |
| `/health` | none | Uptime checks (§4) |

The connector has a small server of its own on the PC (§5). Every response carries `x-request-id`.

---

## 1. Public API: `/v1`

Works with the official OpenAI SDKs: set `base_url` to `<base address>/v1` and `api_key` to an llm-hub key.

```python
from openai import OpenAI

client = OpenAI(base_url="https://llm-hub.<account>.workers.dev/v1", api_key="llmh_...")
stream = client.chat.completions.create(
    model="chat-default",
    messages=[{"role": "user", "content": "Say hello"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="")
```

```js
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "https://llm-hub.<account>.workers.dev/v1", apiKey: "llmh_..." });
const answer = await client.chat.completions.create({
  model: "chat-default",
  messages: [{ role: "user", content: "Say hello" }],
});
console.log(answer.choices[0].message.content, answer.usage);
```

Both SDKs retry 429 and 5xx answers twice by themselves. Set `max_retries=0` (`maxRetries: 0`) to see the first error. Keep keys on
a server or in a script: `/v1` sends no CORS headers, so browser code cannot use it.

### `GET /v1/models`

The models and aliases that the key may use. A model has to be installed and exposed.

```json
{ "object": "list",
  "data": [
    { "id": "qwen3:1.7b", "object": "model", "created": 1765584000, "owned_by": "local" },
    { "id": "chat-default", "object": "model", "created": 1765584000, "owned_by": "alias" }
  ] }
```

### `POST /v1/chat/completions`

| Field | Rules |
|---|---|
| `model` | Required. Name of a model or an alias |
| `messages` | Required, 1–200. `role` is `system`, `user` or `assistant`. `content` is a string or an array of `{type:"text", text}` |
| `stream` | Default false |
| `stream_options.include_usage` | Adds a last chunk with token counts |
| `temperature`, `top_p` | 0–2, 0–1 |
| `max_tokens`, `max_completion_tokens` | At least 1, capped at the model's longest answer. The second one wins |
| `stop` | A string, or up to 4 |
| `seed` | Integer |
| `presence_penalty`, `frequency_penalty` | −2 to 2 |
| `n` | Only 1 |
| `user` | Accepted and ignored |

- **Refused with 400 `unsupported_parameter`:** `tools`, `tool_choice`, `functions`, `function_call`, `response_format`, `logprobs`,
  `top_logprobs`, `n` above 1, and image or audio content. Values that ask for nothing are accepted, such as `null`, `tools: []` or
  `response_format: {"type":"text"}`.
- **Unknown fields** are ignored.
- **The body** may have 1 MB. A conversation that is longer than the model's context (4,096 tokens by default) is cut by Ollama
  without an error.
- **Settings that the request leaves out** come from the model's page in the web app.
- **Thinking** is off unless it is turned on for the model. The reasoning is not returned, but uses up `max_tokens`.

**Answer without streaming**

```json
{
  "id": "chatcmpl-0193b7f2-…",
  "object": "chat.completion",
  "created": 1765584000,
  "model": "chat-default",
  "choices": [{ "index": 0, "message": { "role": "assistant", "content": "Hello!" }, "finish_reason": "stop" }],
  "usage": { "prompt_tokens": 12, "completion_tokens": 3, "total_tokens": 15 }
}
```

`model` is what the client asked for. `finish_reason` is `stop` or `length`.

**Answer with streaming** (`text/event-stream`)

```
data: {"id":"chatcmpl-…","object":"chat.completion.chunk",…,"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}

data: {"id":"chatcmpl-…","object":"chat.completion.chunk",…,"choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}

data: {"id":"chatcmpl-…","object":"chat.completion.chunk",…,"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]
```

An error after the stream has started is one last event, without `[DONE]`:

```
data: {"error":{"message":"Node disconnected during generation","type":"server_error","code":"node_disconnected"}}
```

### `/v1` error format and codes

```json
{ "error": { "message": "…", "type": "invalid_request_error", "param": "model", "code": "model_not_found" } }
```

| HTTP | `code` | `type` | When |
|---|---|---|---|
| 400 | `invalid_request` | invalid_request_error | The body does not fit the schema (`param` says where) |
| 400 | `unsupported_parameter` | invalid_request_error | A field from the refused list |
| 401 | `invalid_api_key` | authentication_error | Missing, malformed, unknown, revoked, expired or deleted key. Always the same body |
| 403 | `https_required` | permission_error | Sent over plain `http://`. The key was readable on the way: replace it |
| 403 | `model_not_allowed` | permission_error | The key may not use this model |
| 404 | `model_not_found` | invalid_request_error | No exposed and installed model or alias with this name |
| 404 | `not_found` | invalid_request_error | Unknown path, with a valid key |
| 413 | `request_too_large` | invalid_request_error | Body above 1 MB |
| 429 | `rate_limited` | rate_limit_error | The key's requests per minute (`Retry-After`) |
| 429 | `key_queue_full` | rate_limit_error | The key already has 4 requests waiting (`Retry-After: 10`) |
| 429 | `quota_exceeded` | rate_limit_error | The key's monthly tokens are used up |
| 502 | `engine_error` | server_error | Ollama failed. Details are in its log |
| 502 | `node_disconnected` | server_error | The connection to the PC broke off |
| 503 | `node_offline` | server_error | The PC is not connected |
| 503 | `node_paused` | server_error | The owner has paused the PC |
| 503 | `queue_full` / `queue_timeout` | server_error | Busy (`Retry-After: 10` on `queue_full`) |
| 503 | `storage_unavailable` | server_error | Database error or daily limit |
| 504 | `timeout` | server_error | No first token, silence, or too long in total |

**Internal code → public code.** Internal (protocol) codes are in `UPPER_SNAKE`. `openai/errors.ts` maps them in one place:

| Internal code | Public code |
|---|---|
| `NODE_OFFLINE`, `NODE_PAUSED`, `NODE_DISCONNECTED`, `QUEUE_FULL`, `KEY_QUEUE_FULL`, `QUEUE_TIMEOUT`, `RATE_LIMITED`, `MODEL_NOT_FOUND` | The same in lower case |
| `ENGINE_ERROR`, `ENGINE_OOM`, `PROTOCOL_ERROR`, `OP_FAILED` | `engine_error` |
| `TIMEOUT_FIRST_TOKEN`, `TIMEOUT_IDLE`, `TIMEOUT_MAX_DURATION` | `timeout` |
| `CANCELLED` | Not sent, because the client is gone. Logged as `cancelled` with 499 |

---

## 2. Admin API: `/api`

Made for the web app. It can change with every version.

### Conventions

- JSON in and out. Times are UTC epoch milliseconds.
- `POST`, `PUT`, `PATCH` and `DELETE` need `Content-Type: application/json` and an `Origin` equal to the site's own, or they get 403
  ([security §4](security.md#4-csrf)).
- **Errors:** `{ "error": { "code", "message", "details"? } }`. Codes: `validation_failed` (400, with `details.fields`),
  `unauthenticated`, `mfa_required` and `invalid_credentials` (401), `forbidden` and `https_required` (403), `not_found` (404),
  `conflict` (409), `locked_out` (429), `node_offline` (503), `internal` (500).
- **Lists:** `{ items, nextCursor }`. Paged ones take `?limit=` (1–100, default 50) and `?cursor=`.
- **Bodies are strict:** an unknown field gives 400. They are limited to 16 KB, chat messages to 256 KB.
- **Login:** every route needs a full session. Exceptions are marked below as *public* or *password only* (the second factor is still
  missing). The list is `API_ACCESS` in `middleware/session-auth.ts`, and a test compares it with all routes.

### Auth

| Method and path | Notes |
|---|---|
| `POST /api/auth/login` *public* | `{username, password}` → `{ mfaRequired: true, enrollmentRequired }` and a cookie |
| `POST /api/auth/totp/verify` *password only* | `{code}` or `{recoveryCode}` → full session |
| `POST /api/auth/totp/enroll` *password only* | → `{ otpauthUrl, secretBase32 }`. Only while no authenticator is set up |
| `POST /api/auth/totp/enroll/confirm` *password only* | `{code}` → `{ recoveryCodes }`: 8, shown once |
| `POST /api/auth/logout` *public* | Always 204 |
| `GET /api/auth/me` *password only* | `{ username, mfaPassed, totpEnabled }` |
| `POST /api/auth/password` | `{currentPassword, newPassword}`. Ends every other session |
| `POST /api/auth/sessions/revoke-others` | Ends every other session |

Login, verify, confirm, password and revoke-others each set a new session token. A lockout is 429 `locked_out` with `Retry-After`.

### Applications & keys

| Method and path | Notes |
|---|---|
| `GET /api/apps`, `GET /api/apps/:appId` | With the number of keys and the last use |
| `POST /api/apps` | `{name, description?}`. The name is unique, 1–64 characters |
| `PATCH /api/apps/:appId` | `{name?, description?}` |
| `DELETE /api/apps/:appId` | With its keys, for good. 409 while a key is active. Its request logs stay |
| `GET /api/apps/:appId/keys` | Never returns secrets. Adds `monthRequests` and `monthTokens` |
| `POST /api/apps/:appId/keys` | `{name, allowedModels?, rpmLimit?, monthlyTokenQuota?, expiresAt?}` → the key, **shown once** |
| `PATCH /api/keys/:id` | The same fields. Not for a revoked key (409) |
| `POST /api/keys/:id/revoke` | Cannot be undone |

- `rpmLimit` is 1–1000 (default 20), `monthlyTokenQuota` up to 1,000,000,000 or `null`, `expiresAt` in the future or `null`.
- `allowedModels` has 1–50 models or aliases. `null` allows all exposed ones.
- `status` of a key is `active`, `expired` or `revoked`. An expired key can be extended.

### Models & aliases

| Method and path | Notes |
|---|---|
| `GET /api/models` | `{ online, items, nextCursor }`: settings, and what the PC says (`installed`, `loaded`, `vramMb`, `maxContextLength`) |
| `PATCH /api/models/:name` | `{exposed?, displayName?, contextLength?, maxOutputTokens?, defaultParams?, systemPrompt?}` |
| `POST /api/models/pull` | `{name}` → 202 `{opId}` |
| `DELETE /api/models/:name` | → 202 `{opId}`. 409 while an alias points to it |
| `POST /api/models/:name/load`, `…/unload` | → 202 `{opId}` |
| `GET /api/ops`, `GET /api/ops/:opId` | Operations of the last 24 h: `status` is `running`, `succeeded` or `failed` |
| `POST /api/ops/:opId/cancel` | → 202 |
| `GET /api/aliases` | |
| `PUT /api/aliases/:alias` | `{modelName}`: creates or changes it. 409 if a model has this name |
| `DELETE /api/aliases/:alias` | |

- Names in paths are URL-encoded: `qwen3%3A1.7b`.
- `contextLength` is 512–131,072 and at most what the model supports. `maxOutputTokens` is at most the context length.
  `defaultParams` is `{temperature?, top_p?, seed?, think?}` and is replaced as a whole.
- An alias has 2–48 lower-case letters, digits, dots and hyphens. It may be the name of an OpenAI model, for clients that accept no
  others.
- 202 means that the PC was asked. Refusals: 503 `node_offline`, `queue_full` (10 operations are open) or `node_paused` (only a load).
  Asking for what is already running returns the same `opId`.
- A deleted model keeps its settings. When it is downloaded again, it is served as before.

### Node

| Method and path | Notes |
|---|---|
| `GET /api/node` | `{ online, paused, unloadPending, connectedAt, lastSeenAt, nodeInfo, metrics, loadedModels, queue: {inFlight, waiting} }` |
| `POST /api/node/pause`, `POST /api/node/resume` | No body → the new status |

`unloadPending` is true until the PC has confirmed that a pause has freed the memory. `metrics` is `null` while offline.

### Usage & logs

| Method and path | Notes |
|---|---|
| `GET /api/usage/summary?from&to&groupBy=day\|model\|app&source?&utcOffset?` | `{ buckets, totals }` with requests, errors, cancelled, tokens, cold starts and speed. At most 90 days |
| `GET /api/usage/requests?from&to&appId?&model?&status?&source?&limit&cursor` | Log rows, newest first |
| `GET /api/audit?category?&limit&cursor` | Audit log. `category` is `security`, `changes` or `pc` |

- `from` is included, `to` is not. `utcOffset` is in minutes east of UTC and decides where a day begins.
- `status` is `ok`, `error` or `cancelled`. `source` is `api`, `chat` or `system` (titles).
- `errors` does not count `cancelled`. A cold start is a request that had to load the model for 1 s or more; the average speed leaves
  it out.

### Chat and presets

| Method and path | Notes |
|---|---|
| `GET /api/conversations?limit&cursor` | `{ pinned, items, nextCursor }`, newest first |
| `POST /api/conversations/search` | `{query}`: searches titles, at most 50 results |
| `POST /api/conversations` | `{model, presetId?}` |
| `GET /api/conversations/:id?cursor` | With its newest 200 messages |
| `PATCH /api/conversations/:id` | `{title?, model?, presetId?, pinned?}` |
| `DELETE /api/conversations/:id` | For good, with its messages |
| `POST /api/conversations/:id/messages` | `{content, model?, params?}` → stream |
| `POST /api/conversations/:id/regenerate` | `{model?, params?}` → stream. The old answer stays until the new one has text |
| `POST /api/conversations/:id/edit-last` | `{content, model?, params?}` → stream. Replaces the last message of the owner |
| `GET`, `POST /api/presets`; `PATCH`, `DELETE /api/presets/:id` | `{name, model, systemPrompt?, params?}`, at most 100 |

- `content` has at most 32,000 characters. `params` is `{temperature?, top_p?, max_tokens?, think?}`.
- The message is stored before the PC is asked. If the request is refused, it stays in the chat without an answer.
- An answer is stored as `complete`, `cancelled` (with the text so far) or `error`.
- Search is a POST because Cloudflare logs the address of every request.

### SPA chat SSE format

```
event: start
data: {"requestId":"…","messageId":"…","queueMs":0,"truncated":false}

event: delta
data: {"content":"Hel"}            // or {"reasoning":"…"}

event: done
data: {"finishReason":"stop","usage":{"promptTokens":12,"completionTokens":3},"timings":{"ttftMs":420,"totalMs":1900,"tokensPerSec":38.2}}

event: error
data: {"code":"node_disconnected","message":"…"}
```

The stream opens at once, and `start` comes when the model gets the request. Until then the client is waiting in the queue. A comment
line every 0.5 s lets the hub notice when the page is gone.

---

## 3. Node endpoint

`GET /node/connect` with `Upgrade: websocket` and the node token. Checked in this order: 403 `https_required`, 426 `upgrade_required`,
401 `unauthorized`. A wrong protocol version is accepted and closed with `4426`. The rest is in the
[connector protocol](connector-protocol.md).

## 4. Health

`GET /health` → `{ "status": "ok" }`. It says nothing about the PC.

## 5. Local server on the PC

Served by the connector at `http://localhost:8790`, for this PC only. Only `GET`, no login, numbers and codes only.
Who may read it: [security §12](security.md#12-the-pc-side).

| Path | Returns |
|---|---|
| `/`, `/page.js`, `/page.css` | The local dashboard |
| `/live` | Server-sent events, one per second: connection, GPU, loaded models, running requests, the last 10 errors |
| `/history?days=1\|7\|30&offset=<minutes>` | Numbers for the charts: tokens by model, time to the first token, GPU. `offset` is how far the viewer's clock is ahead of UTC |

```json
{
  "at": 1798344864904,
  "hub": { "state": "connected", "since": 1798344838966 },
  "gpu": { "name": "…", "utilPct": 97, "vramUsedMb": 1749, "vramTotalMb": 4096, "tempC": 61, "powerW": 40 },
  "loaded": [{ "name": "qwen3:1.7b", "vramMb": 1628, "expiresAt": 1798345164904 }],
  "running": [{ "model": "qwen3:1.7b", "startedAt": 1798344863000, "firstTokenAt": 1798344863120, "pieces": 190 }],
  "errors": [{ "at": 1798344830000, "source": "hub", "code": "1006", "count": 3 }]
}
```

- `hub.state` is `connecting`, `connected` or `replaced`. A pause is not known here.
- `gpu` is null when the card cannot be read, `loaded` when Ollama does not answer.
- `/history` answers `{ from, to, stepMs, gpuStepMs, tokens, firstToken, gpu }`. Steps are 1 hour, 6 hours or 1 day; for the GPU
  5 minutes, 1 hour or 6 hours. Steps without numbers are left out.

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | `/history` with other values |
| 403 | `forbidden` | Not opened as `localhost`, or asked by another website |
| 404, 405 | `not_found`, `method_not_allowed` | |
| 503 | `too_many_viewers` | 8 viewers are watching `/live` |
| 503 | `no_history` | No history file, or it cannot be read |
