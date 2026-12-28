> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# HTTP API

> **Describes what is built today.** Planned changes are in [ROADMAP.md](ROADMAP.md) and come before this
> document; each task updates it. [What counts when](INDEX.md).

Base URL: `https://llm-hub.<account>.workers.dev` (local: `http://localhost:8787`).

| Prefix | Auth | Audience |
|---|---|---|
| `/v1/*` | `Authorization: Bearer <api key>` | Owner's apps/scripts (OpenAI-compatible) |
| `/api/*` | Session cookie `__Host-session` + CSRF rules | The SPA only |
| `/node/connect` | `Authorization: Bearer <NODE_TOKEN>` | The connector (WebSocket upgrade) |
| `/health` | none | Uptime checks |

The connector has a small server of its own on the PC (§5).

Every response carries `x-request-id`. All timestamps in `/api` responses are epoch ms.

---

## 1. Public API — `/v1` (OpenAI-compatible subset)

Works with official OpenAI SDKs by setting `base_url` to `<base>/v1` and `api_key` to an llm-hub key.

### `GET /v1/models`
Lists models the key may use: exposed + installed models, plus aliases, filtered by the key's
`allowed_models`.
```json
{ "object": "list",
  "data": [
    { "id": "qwen3:1.7b", "object": "model", "created": 1765584000, "owned_by": "local" },
    { "id": "chat-default", "object": "model", "created": 1765584000, "owned_by": "alias" }
  ] }
```

### `POST /v1/chat/completions`

**Supported request fields**

| Field | Rules |
|---|---|
| `model` | required; model name or alias |
| `messages` | required, 1–200 items; `role` ∈ `system`,`user`,`assistant`; `content` string, or an array of `{type:"text",text}` parts (joined with `\n`) |
| `stream` | boolean, default false |
| `stream_options.include_usage` | boolean |
| `temperature` | 0–2 |
| `top_p` | 0–1 |
| `max_tokens` / `max_completion_tokens` | ≥1; capped at the model's `max_output_tokens` (default applied if absent). If both are sent, `max_completion_tokens` wins |
| `stop` | string or ≤4 strings |
| `seed` | integer |
| `presence_penalty`, `frequency_penalty` | −2–2, passed to the engine |
| `user` | accepted, ignored |
| `n` | must be 1 if present |

**Rejected with 400 `unsupported_parameter`:** `tools`, `tool_choice`, `functions`, `function_call`,
`response_format`, `logprobs`, `top_logprobs`, `n>1`, image/audio content parts.
Some clients send these by default, so values that ask for nothing are accepted: `null`, empty
`tools`/`functions`, `tool_choice`/`function_call` `"none"` or `"auto"`, `logprobs: false`,
`top_logprobs: 0`, `response_format: {"type":"text"}`, `n: 1`.
Unknown fields not listed anywhere: ignored. Optional supported fields may be `null` (= absent).

Request body limit: 1 MB (1,000,000 bytes). The model's context is far smaller (4,096 tokens by
default): Ollama cuts a conversation that does not fit, without an error.

**Where the other settings come from:** the model's `default_params` apply when the request does not
set a value; `num_ctx` is the model's `context_length`. Thinking is off unless the model's
`default_params.think` is `true`: the reasoning is dropped here but still uses up `max_tokens`.

**Non-streaming response**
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
`model` echoes what the client requested (alias or name). `finish_reason` ∈ `stop`, `length`.

**Streaming response** (`Content-Type: text/event-stream`)
```
data: {"id":"chatcmpl-…","object":"chat.completion.chunk","created":1765584000,"model":"chat-default","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}

data: {"id":"chatcmpl-…","object":"chat.completion.chunk",…,"choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}

data: {"id":"chatcmpl-…","object":"chat.completion.chunk",…,"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"id":"chatcmpl-…","object":"chat.completion.chunk",…,"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}

data: [DONE]
```
The usage chunk is sent only when `stream_options.include_usage` is true. The response starts at the
first token, so a failure before that keeps its HTTP status from the table below.
Reasoning text from "thinking" models is **not** included in `/v1` content (it is dropped);
the SPA chat shows it separately.

**Error after the stream started:** one event, then close (no `[DONE]`):
```
data: {"error":{"message":"Node disconnected during generation","type":"server_error","code":"node_disconnected"}}
```

### Using an OpenAI SDK
Set `OPENAI_BASE_URL` (`https://llm-hub.<account>.workers.dev/v1`) and `OPENAI_API_KEY` (a key from
the Applications page); both SDKs read them. CI runs the Node SDK against the Worker (task 3.9).

```js
// check.mjs: npm install openai && node check.mjs
import OpenAI from "openai";
const client = new OpenAI();
const request = { model: "chat-default", messages: [{ role: "user", content: "Say hello" }] };
const answer = await client.chat.completions.create(request);
console.log(answer.choices[0].message.content, answer.usage);
for await (const chunk of await client.chat.completions.create({ ...request, stream: true }))
  process.stdout.write(chunk.choices[0]?.delta.content ?? "");
```
```python
# check.py: pip install openai && python check.py
from openai import OpenAI
client = OpenAI()
request = {"model": "chat-default", "messages": [{"role": "user", "content": "Say hello"}]}
answer = client.chat.completions.create(**request)
print(answer.choices[0].message.content, answer.usage)
for chunk in client.chat.completions.create(**request, stream=True):
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)
```
Both SDKs retry 429 and 5xx answers twice by themselves. Set `maxRetries: 0` / `max_retries=0` to see
the first error, for example when the PC is offline or a quota is used up.

### `/v1` error format and codes
```json
{ "error": { "message": "…", "type": "invalid_request_error", "param": "model", "code": "model_not_found" } }
```

| HTTP | `code` | `type` | When |
|---|---|---|---|
| 400 | `invalid_request` | invalid_request_error | Schema validation failed (`param` set) |
| 400 | `unsupported_parameter` | invalid_request_error | Field from the rejected list |
| 401 | `invalid_api_key` | authentication_error | Missing, malformed, unknown, wrong, revoked, expired or deleted key: always the same body. Checked before anything else, so an unknown `/v1` path without a valid key is 401 too |
| 403 | `https_required` | permission_error | Request sent over plain `http://` (`param: null`); the key has crossed the network unencrypted, so rotate it |
| 403 | `model_not_allowed` | permission_error | Model not in key's allowlist |
| 404 | `model_not_found` | invalid_request_error | Not an exposed+installed model or alias |
| 404 | `not_found` | invalid_request_error | Unknown `/v1` path, with a valid key (`param: null`) |
| 413 | `request_too_large` | invalid_request_error | Body > 1 MB |
| 429 | `rate_limited` | rate_limit_error | Key RPM exceeded (`Retry-After`) |
| 429 | `key_queue_full` | rate_limit_error | This key already has 4 requests waiting (`Retry-After: 10`) |
| 429 | `quota_exceeded` | rate_limit_error | Monthly token quota reached |
| 502 | `engine_error` | server_error | Ollama failed (fixed message; the details are in Ollama's log) |
| 502 | `node_disconnected` | server_error | Connector dropped mid-request |
| 503 | `node_offline` | server_error | PC/connector not connected |
| 503 | `node_paused` | server_error | Owner paused the node |
| 503 | `queue_full` / `queue_timeout` | server_error | Busy (`Retry-After: 10` on `queue_full`) |
| 503 | `storage_unavailable` | server_error | D1 failure/limit |
| 504 | `timeout` | server_error | First-token / idle / max-duration timeout |

Internal (protocol) codes are `UPPER_SNAKE` (see CONNECTOR_PROTOCOL.md); the Worker maps them to the
lower-case API codes above in one place (`openai/errors.ts`, used by the Worker and the hub's encoders):

| Internal code | Public code |
|---|---|
| `NODE_OFFLINE` / `NODE_PAUSED` / `NODE_DISCONNECTED` | `node_offline` / `node_paused` / `node_disconnected` |
| `QUEUE_FULL` / `QUEUE_TIMEOUT` | `queue_full` / `queue_timeout` |
| `KEY_QUEUE_FULL` | `key_queue_full` |
| `RATE_LIMITED` | `rate_limited` |
| `MODEL_NOT_FOUND` | `model_not_found` (the engine no longer has the model; also triggers an inventory refresh) |
| `ENGINE_ERROR` / `ENGINE_OOM` / `PROTOCOL_ERROR` | `engine_error` |
| `TIMEOUT_FIRST_TOKEN` / `TIMEOUT_IDLE` / `TIMEOUT_MAX_DURATION` | `timeout` |
| `CANCELLED` / `OP_FAILED` | `cancelled` (499, logged only) / `engine_error` |

The error middleware sets `Retry-After` whenever the error carries `retryAfterSec` (the hub sends
it with `RATE_LIMITED`, `KEY_QUEUE_FULL` and `QUEUE_FULL`).
| `CANCELLED` | not sent (client is gone, or was cut off because it did not read: ARCH §3); logged with status `cancelled`, HTTP 499 |

### Client example (for docs/tests)
```python
from openai import OpenAI
client = OpenAI(base_url="https://llm-hub.<account>.workers.dev/v1", api_key="llmh_…")
for chunk in client.chat.completions.create(
        model="chat-default", stream=True,
        messages=[{"role": "user", "content": "Say hi"}]):
    print(chunk.choices[0].delta.content or "", end="")
```

---

## 2. Admin API — `/api` (SPA only)

**Conventions**
- JSON in/out. Mutating requests (`POST/PUT/PATCH/DELETE`) must send `Content-Type: application/json`
  and an `Origin` equal to the Worker's origin (CSRF — see SECURITY.md).
- Errors: `{ "error": { "code": "not_found", "message": "…", "details"?: {...} } }` with codes
  `validation_failed` (400), `unauthenticated` (401), `mfa_required` (401),
  `invalid_credentials` (401, wrong password, TOTP code or recovery code), `forbidden` (403),
  `not_found` (404), `conflict` (409), `locked_out` (429), `node_offline` (503), `internal` (500),
  `https_required` (403, request over plain `http://`, see SECURITY §8).
- Lists use cursor pagination: `?limit=50&cursor=<opaque>` → `{ "items": [...], "nextCursor": "…"|null }`.
- Session middleware: every `/api` route except those marked *public* requires a session with
  `mfa_passed=1`; routes marked *mfa-pending* accept a session with `mfa_passed=0`.
- As built (task 2.5): the markers live in one table, `API_ACCESS` in
  `apps/worker/src/middleware/session-auth.ts`; anything not listed, including unknown `/api`
  paths, needs a full session (so a visitor without a session gets 401, not 404). A test walks
  every registered `/api` route and keeps the table equal to the markers here.
- CSRF (task 2.5): a `POST/PUT/PATCH/DELETE` under `/api` (login included) whose `Origin` is
  missing, `null` or not the Worker's own origin, or whose media type is not `application/json`
  (parameters such as `charset` allowed; also required on requests without a body), gets 403
  `forbidden` before any session or database work.

### Auth
| Method & path | Notes |
|---|---|
| `POST /api/auth/login` *public* | `{username, password}` → sets cookie; `{ mfaRequired: true, enrollmentRequired: boolean }` |
| `POST /api/auth/totp/verify` *mfa-pending* | `{code}` (6 digits) or `{recoveryCode}` → session upgraded to `mfa_passed=1` |
| `POST /api/auth/totp/enroll` *mfa-pending, only if not enabled* | → `{ otpauthUrl, secretBase32 }` (QR rendered client-side) |
| `POST /api/auth/totp/enroll/confirm` *mfa-pending* | `{code}` → enables TOTP, returns `{ recoveryCodes: string[8] }` (shown once) |
| `POST /api/auth/logout` *public* | Deletes the session if there is one, clears the cookie; always 204 |
| `GET /api/auth/me` *mfa-pending* | `{ username, mfaPassed, totpEnabled }` |
| `POST /api/auth/password` | `{currentPassword, newPassword}`; ends every other session and sets a new cookie |
| `POST /api/auth/sessions/revoke-others` | Ends every other session and sets a new cookie |

As built (task 2.4, `routes/api/auth.ts`):
- Responses: login `200 { mfaRequired: true, enrollmentRequired }`; verify `200 { mfaPassed: true }`;
  confirm `200 { recoveryCodes }` (8 × `xxxxx-xxxxx`); password and revoke-others
  `200 { revokedSessions: n }`; logout always `204`, with or without a session.
- Cookie: `__Host-session=<token>; Path=/; Max-Age=<remaining absolute lifetime>; Secure; HttpOnly;
  SameSite=Strict`. Login, verify, confirm, password and revoke-others each set a **new** token (the old one is
  deleted); logout answers with the cookie cleared (`Max-Age=0`).
- Verify, confirm and password also set `__Host-known-browser` (180 days, same attributes). It marks the browser for
  the lockout rules and opens nothing (SECURITY §2).
- Errors: wrong credentials → 401 `invalid_credentials`; no or dead session → 401
  `unauthenticated`; a password-only session on a full route → 401 `mfa_required`; lockout → 429
  `locked_out` with `Retry-After` (up to 24 hours for codes); `totp/enroll` and `totp/enroll/confirm` once TOTP is on, confirm
  before enroll, and `totp/verify` before enrollment or on a full session → 409 `conflict`;
  bad bodies → 400 `validation_failed` with `details.fields`. Bodies are limited to 16 KB.

### Applications & keys
| Method & path | Notes |
|---|---|
| `GET /api/apps` | with key counts and last-used |
| `POST /api/apps` | `{name, description?}` |
| `GET /api/apps/:appId` | |
| `PATCH /api/apps/:appId` | `{name?, description?}` |
| `DELETE /api/apps/:appId` | with its keys and their monthly totals, for good → 204; 409 `conflict` while a key is active |
| `GET /api/apps/:appId/keys` | never returns secrets; shows `keyId`, `last4`, limits, status |
| `POST /api/apps/:appId/keys` | `{name, allowedModels?: string[]|null, rpmLimit?, monthlyTokenQuota?: number|null, expiresAt?: number|null}` → `{ key: "llmh_…", ...meta }` **plaintext returned once** |
| `PATCH /api/keys/:id` | `{name?, allowedModels?, rpmLimit?, monthlyTokenQuota?, expiresAt?}` |
| `POST /api/keys/:id/revoke` | idempotent |

As built (tasks 3.3 and 9.5):
- Creates answer 201. Lists are `{ items, nextCursor: null }` (no paging). Bodies are strict: an unknown
  field → 400 `validation_failed`, like an empty `PATCH`. Unknown ids → 404.
- An app is `{ id, name, description, createdAt, updatedAt, keyCount, activeKeyCount, lastUsedAt }`.
  Name 1–64 characters and unique (409 `conflict`); description ≤ 500, `null` clears it.
- An app can be deleted when none of its keys is active (all revoked or expired, or none). Its name is
  free again at once. Its request logs stay until their normal end, with an `appId` that no app has.
- A key is `{ id, appId, name, keyId, last4, allowedModels, rpmLimit, monthlyTokenQuota, expiresAt,
  revokedAt, lastUsedAt, createdAt, status }`, `status` ∈ `active`, `expired`, `revoked`. Only the
  create response also has `key`. The list adds `monthRequests` and `monthTokens` (task 4.1): the use
  in the current UTC month, as the quota check counts it. Answers that did not finish count with an estimate
  (DATA_MODEL "Usage and metrics"). Requests that were accepted before the quota was reached finish and count, so
  `monthTokens` can go above it (ARCHITECTURE §3 "Quota").
- Limits: `rpmLimit` 1–1000 (default 20); `monthlyTokenQuota` 1–1,000,000,000 or `null`; `expiresAt`
  in the future or `null`; `allowedModels` 1–50 entries or `null` (all exposed models), each a known
  model or alias. Entries a key already has stay valid after their model or alias is gone.
- An expired key can be extended. A revoked key cannot be changed (409) or restored.

### Models & aliases
| Method & path | Notes |
|---|---|
| `GET /api/models` | D1 config merged with live hub state (`loaded`, `vramMb`, `maxContextLength`) |
| `PATCH /api/models/:name` | `{exposed?, displayName?, contextLength?, maxOutputTokens?, defaultParams?, systemPrompt?}` |
| `POST /api/models/pull` | `{name}` → 202 `{opId}`. The PC decides where it downloads from (SECURITY §12): otherwise the operation fails and says why |
| `DELETE /api/models/:name` | → 202 `{opId}`; refuses if an alias points to it (409, `details.aliases`) |
| `POST /api/models/:name/load` | warm the model → 202 `{opId}` |
| `POST /api/models/:name/unload` | → 202 `{opId}` |
| `GET /api/ops` | the last 24 h, newest first: `{ items, nextCursor: null }` |
| `GET /api/ops/:opId` | `{ opId, kind, target, status: "running"|"succeeded"|"failed", progress?: {status, completed?, total?}, error?: {code, message}, startedAt, finishedAt? }` |
| `POST /api/ops/:opId/cancel` | → 202 `{opId}`, also when it has ended |
| `GET /api/aliases` | |
| `PUT /api/aliases/:alias` | `{modelName}` (create or retarget) |
| `DELETE /api/aliases/:alias` | |

Model names in paths are URL-encoded (`qwen3%3A1.7b`, `hf.co%2Fuser%2Fmodel%3AQ4`).

As built (tasks 3.2, 5.3 and 5.4):
- `GET /api/models` → `{ online, items, nextCursor: null }`, ordered by name. Each item has every
  `models` column in camelCase (DATA_MODEL) plus `loaded`, `vramMb` (number or null) and
  `maxContextLength` (what the PC reports for the model, or null). It syncs the table with the PC's
  inventory first. Models no longer on the PC stay listed with
  `installed: false`. `loaded` can be up to 30 s old, and is `false` while the PC is offline.
- `PATCH /api/models/:name` returns the stored model (without `loaded`, `vramMb` and
  `maxContextLength`). An unknown field, an empty body or a value outside its limits → 400 `validation_failed`; unknown model → 404. Limits:
  `contextLength` 512–131,072 and at most what the PC reports for the model; `maxOutputTokens` from 1
  to the context length; `displayName` 1–64 and `systemPrompt` 1–8,000 characters, `null` clears them;
  `defaultParams` `{temperature? 0–2, top_p? 0–1, seed?, think?}`, replaced as a whole. `think: true` is
  refused when the model is known not to support it.
- Operations: 202 means the PC was asked. 503 `node_offline`, `queue_full` (10 are open) or, for a load,
  `node_paused`. Delete, load and unload → 404 for an unknown model, 409 if it is not on the PC. Asking
  for what is already running gives the same `opId`.
- A download name without a tag gets `:latest`, as in the engine's own list.
- Failed operations have lower-case codes: `cancelled`, `node_disconnected`, `model_not_found`,
  `engine_oom` or `op_failed`. `message` is the engine's own.
- A deleted model keeps its row (`installed: false`) and settings. Downloaded again, it is served as
  before, `exposed` included.
- `GET /api/aliases` → `{ items: [{ alias, modelName, updatedAt }], nextCursor: null }`.
- An alias has 2 to 48 lowercase letters, digits, dots and hyphens and starts with a letter or digit. It may
  be the name of an OpenAI model (`gpt-4o-mini`), for clients that accept no others. The owner's model
  answers, with its own context length and abilities, which such a client may not expect.
- `PUT /api/aliases/:alias` → the alias. 409 `conflict` if a model has that name; 400
  `validation_failed` with `details.fields` for a bad alias or an unknown target. The target may be
  hidden; it is then not served until exposed. `DELETE` → 204, or 404.

### Node
| Method & path | Notes |
|---|---|
| `GET /api/node` | `{ online, paused, unloadPending, connectedAt, lastSeenAt, nodeInfo, metrics, loadedModels, queue: {inFlight, waiting} }` |
| `POST /api/node/pause` | no body → the new status, as `GET /api/node` |
| `POST /api/node/resume` | same |

As built (task 4.2):
- **Pause** works while the PC is offline too. New and waiting requests get 503 `node_paused`, the
  running ones finish (at most 10 minutes), then the PC unloads all models. `unloadPending` is true
  until it has confirmed that; pausing again repeats an unload that failed. Both calls are idempotent
  and audited (`node.pause`, `node.resume`) only when they change something.
- `nodeInfo` is `{ nodeId, connectorVersion, protocolVersion, engine: {name, version}, gpu?, maxConcurrency? }`
  (`maxConcurrency`: requests that run at once), the last known one while offline, or `null` if the PC has
  never connected. `connectedAt` is `null` while offline. `lastSeenAt` is the last report (every 30 s while
  online).
- `metrics` is `{ receivedAt, gpu: {utilPct?, vramUsedMb?, vramTotalMb?, tempC?, powerW?} | null }`, and
  `null` while offline or before the first report of this connection; `loadedModels`
  (`{ name, vramMb, expiresAt? }`) is then empty, which means unknown.

### Usage & logs
| Method & path | Notes |
|---|---|
| `GET /api/usage/summary?from&to&groupBy=day\|model\|app&source?&utcOffset?` | `{ buckets: [{key, requests, errors, cancelled, promptTokens, completionTokens, coldStarts, avgTokensPerSec}], totals }` (max range 90 days) |
| `GET /api/usage/requests?from&to&appId?&model?&status?&source?&limit&cursor` | request log rows, newest first |
| `GET /api/audit?category?&limit&cursor` | audit log rows, newest first; `category` ∈ `security`, `changes`, `pc` |

As built (task 4.1):
- `from` (included) and `to` (not included) are required epoch milliseconds, at most 90 days apart.
  `limit` is 1–100 (default 50). An unknown or invalid parameter, or a cursor the API did not make →
  400 `validation_failed` with `details.fields` (`(query)` for an unknown name).
- **Summary:** `groupBy=day` gives every day of the period in order, with zeros for a day without
  requests; `key` is `YYYY-MM-DD`. `utcOffset` is in minutes east of UTC (−720 to 840, default 0) and
  sets where a day starts, e.g. `60` for UTC+1. It is one fixed offset, so days around a
  daylight saving change are an hour off. `model` and `app` groups come with the most requests first;
  `key` is the resolved model or the app id, and `null` for an unknown model or a request without an app.
- `errors` does not include `cancelled`. `coldStarts` are successful requests that had to load the
  model first (load time of 1 s or more).
- `avgTokensPerSec` covers successful requests that were not cold starts, and is `null` without any.
  `totals` averages over all those requests, not over the buckets.
- **Audit:** the category follows from the first part of `action`: `auth.` is `security`; `app.`, `key.`,
  `model.` and `alias.` are `changes`; `node.` is `pc`. An action of any other kind is listed only without
  `category`.
- **Requests:** every `request_logs` column in camelCase (DATA_MODEL). `model` filters on the resolved
  model, not the alias; `status` ∈ `ok`, `error`, `cancelled`; `source` ∈ `api`, `chat`,
  `system`; rows from before task 9.2 can have `playground`. Filters combine.
- **Audit:** `{ id, at, action, targetType, targetId, details, ip }` (DATA_MODEL `audit_log`).

### Chat and presets

| Method & path | Notes |
|---|---|
| `GET /api/conversations?limit&cursor` | newest first; `{ pinned, items, nextCursor }` |
| `POST /api/conversations/search` | `{query}`: chats with this text in the title |
| `POST /api/conversations` | `{model, presetId?}` |
| `GET /api/conversations/:id?cursor` | with its newest 200 messages |
| `PATCH /api/conversations/:id` | `{title?, model?, presetId?, pinned?}` |
| `DELETE /api/conversations/:id` | hard delete (cascade) |
| `POST /api/conversations/:id/messages` | `{content, model?, params?}` → **SSE** (format below); stores user + assistant messages |
| `POST /api/conversations/:id/regenerate` | `{model?, params?}`, may be `{}`: regenerates the last assistant message → SSE |
| `POST /api/conversations/:id/edit-last` | `{content, model?, params?}` replaces the last user message, drops later messages, regenerates → SSE |
| `GET/POST /api/presets`, `PATCH/DELETE /api/presets/:id` | `{name, model, systemPrompt?, params?}` |

Stopping generation = the SPA aborts the fetch (AbortController); the cancellation chain does the rest.

**SPA chat SSE format** (simpler than OpenAI's; event name = type):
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
Every 0.5 s the stream also has an SSE comment (`: waiting` and an empty line), which clients skip. It
lets the hub notice that the page has gone while the model is silent (ARCH §2).

As built (tasks 6.3 and 6.4):
- A conversation is `{ id, title, model, presetId, pinned, createdAt, updatedAt }`. `updatedAt` is the time
  of the last message: renaming or pinning does not change it.
- List: pinned chats (at most 100) are only in `pinned`, and only on the first page. Search finds
  pinned ones too, at most 50; upper and lower case are the same. It is a POST because Cloudflare logs
  the address of every request (SECURITY §11).
- Open: `{ conversation, messages, nextCursor }`, oldest first. `?cursor=<nextCursor>` gives the messages
  before those. A message is `{ id, role, content, reasoning, model, status, truncated, requestId,
  createdAt, stats }`; `stats` (`httpStatus`, `errorCode`, tokens, `ttftMs`, `totalMs`, `tokensPerSec`) comes
  from the request log and is null for the owner's messages and after 90 days.
- Limits: `title` and `query` 1–64, `content` 1–32,000 characters (not only spaces); `params`
  `{temperature?, top_p?, max_tokens?, think?}`. An unknown `presetId` → 400.
- Send: each setting comes from `params`, then the preset, then the model. `model` is for this answer
  only. Thinking is left out for a model that cannot. Only exposed models are served, as on `/v1`:
  otherwise 404 `model_not_found`, and the message is not stored.
- The message is stored before the hub is asked. If the hub refuses (`node_offline`, `node_paused`,
  `queue_full`), the answer is a JSON error and the message stays in the chat without an answer.
- The stream starts at once: `start` comes when the model gets the request, so a client without it yet
  is waiting in the queue. Later failures are an `error` event. `tokensPerSec` can be null.
- The answer is stored when it ends: `complete`, `cancelled` (with the text so far) or `error`.
- Regenerate: the old answer stays until the new one ends with some text; otherwise it is kept. It also
  answers a last message that has no answer. Edit-last: changes the chat only when the hub has accepted
  the request, and the message gets a new id. Both → 409 `conflict` for a chat without a message; edit-last also
  when the message is not the last one any more (another window).
- Title: `New chat`, then the first words of the first message, then a title from the model after the
  first complete answer (some seconds after `done`, so read the chat again). One the owner typed stays.
- A preset is `{ id, name, model, systemPrompt, params, createdAt, updatedAt }`; `params` as for a message
  and replaced as a whole by a PATCH. List by name, without pages. `name` 1–64 characters and unique,
  at most 100 presets (both → 409 `conflict`), `systemPrompt` 1–8,000 or null. `model` may be one that
  is not available.
- A chat refers to its preset: a change counts from the chat's next answer on, and without the preset
  (deleted) the model's settings apply. The preset's `model` is only a suggestion for the UI; the
  server uses the chat's `model`.

---

## 3. Node endpoint

`GET /node/connect` with `Upgrade: websocket` and `Authorization: Bearer <NODE_TOKEN>`.
The Worker checks the token (constant-time) and forwards the request to the `NodeHub` DO, which
accepts the socket. Protocol: CONNECTOR_PROTOCOL.md. Checked in this order: 403 `https_required`
(plain `http://`; SECURITY §8), 426 `upgrade_required` (no `Upgrade: websocket`), 401 `unauthorized`
(missing, malformed or wrong token; the `Bearer` scheme is case-insensitive). The `Authorization`
header is removed before the request reaches the hub. A wrong `X-Protocol-Version` is not an HTTP
error: the hub accepts the socket and closes it at once with `4426`, because a close code needs an
open socket.

## 4. Health

`GET /health` → `{ "status": "ok" }`. Deliberately reveals nothing about the node.

## 5. Local server on the PC

Served by the **connector**, not by the cloud: the local dashboard, and the numbers for it. It is
on `http://localhost:8790` of the PC, unless it is turned off (LOCAL_NODE §2). Only `GET`, no login, numbers and codes
only. Who may read is in SECURITY §12. Errors look like those of `/api`:

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | `/history` with other values than below |
| 403 | `forbidden` | not opened as `localhost`, `127.0.0.1` or `[::1]` with the right port, or asked by another website |
| 404 / 405 | `not_found` / `method_not_allowed` | |
| 503 | `too_many_viewers` | 8 streams of `/live` are open |
| 503 | `no_history` | there is no `HISTORY_FILE`, or it cannot be read |

**`GET /`**, `/page.js` and `/page.css`: the page. It holds no numbers itself. While its tab can be seen, it reads `/live` all
the time and `/history` every 5 minutes. Without a built page (`build:page`) they are 404.

**`GET /live`**: server-sent events, one `data:` line per second. The card and Ollama are asked only while somebody watches,
once for all. A viewer that leaves more than 256 KB unread is dropped.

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

- `hub.state`: `connecting`, `connected`, or `replaced` (another connector took the place). Whether llm-hub is paused is not
  known here.
- `gpu` is null when the card cannot be read, `loaded` when Ollama does not answer; both also in the first second. Values
  that the card does not report are left out.
- `pieces`: parts of the answer so far, about one per token. Ollama gives the exact number only at the end.
- `errors`: the last 10 since the start, newest first; the same one in a row is counted. `source: "request"` has an error
  code and the `model`, `"hub"` the close code of the connection or the HTTP status.

**`GET /history?days=1|7|30&offset=<minutes>`**: the numbers for the charts, from DATA_MODEL "History on the PC". `offset` is how
far the viewer's clock is ahead of UTC (-840 to 840, 0 if left out), so that a day begins at midnight. The result is kept
for a minute.

| `days` | One step | One step of `gpu` |
|---|---|---|
| 1 | 1 hour | 5 minutes |
| 7 | 6 hours | 1 hour |
| 30 | 1 day | 6 hours |

Answer: `{ from, to, stepMs, gpuStepMs, tokens, firstToken, gpu }`. The last step is the running one. `at` is the start of a
step, and steps without numbers are left out.
- `tokens`: `{ at, model, requests, promptTokens, completionTokens }`. `requests` counts failed and cancelled ones too.
- `firstToken`: `{ at, typicalMs, slowestMs }`, from the request's arrival on the PC. Typical is the median.
- `gpu`: `{ at, utilPct, vramUsedMb, vramTotalMb, tempC, powerW }`, the highest values; null when unknown.
