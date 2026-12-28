# Data model

**For** contributors, and owners who want to know what is stored. **Answers:** which data exists, where it lives, and how long it is
kept.

> **Status:** describes what is built. The source of truth is `apps/worker/src/db/schema.ts`.

| Place | Holds |
|---|---|
| Database: Cloudflare D1, or an SQLite file in the container | Everything the owner sees: login, keys, settings, usage, chats, audit log |
| [Hub storage](#durable-object-storage-nodehub) | State of the PC: pause, inventory, model operations |
| [History on the PC](#history-on-the-pc) | Numbers for the local dashboard. Never leaves the PC |

**Conventions**

- Primary keys are UUIDv7 text, unless noted. Times are UTC epoch **milliseconds**, in columns that end with `_at`.
- Booleans are 0 or 1. JSON is text, checked with zod when written and when read.
- Foreign keys are on. Every column that a page filters or sorts by has an index.

## Entity overview

```mermaid
erDiagram
  admin_user ||--o{ sessions : has
  admin_user ||--o{ recovery_codes : has
  applications ||--o{ api_keys : owns
  api_keys ||--o{ key_usage_monthly : accrues
  api_keys ||--o{ request_logs : "made by"
  models ||--o{ model_aliases : "target of"
  presets ||--o{ conversations : "used by"
  conversations ||--o{ messages : contains
```

## Auth

**`admin_user`**: exactly one row. The insert itself makes sure that there is no second one.

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| username | TEXT UNIQUE | |
| password_hash | TEXT | `pbkdf2-sha256$<iterations>$<salt>$<hash>` |
| totp_secret_enc | TEXT NULL | Encrypted with `TOTP_ENC_KEY` (AES-256-GCM) |
| totp_enabled | INTEGER | 1 once an authenticator app is set up |
| totp_last_counter | INTEGER NULL | A code works only once |
| created_at, updated_at | INTEGER | |

**`recovery_codes`**: `id`, `user_id`, `code_hash` (SHA-256), `used_at`. Eight are made with the authenticator.

**`sessions`**

| Column | Type | Notes |
|---|---|---|
| id_hash | TEXT PK | SHA-256 of the cookie's token. The token itself is never stored |
| user_id | TEXT FK | Deleted with the admin |
| created_at, expires_at | INTEGER | At most 7 days |
| last_seen_at | INTEGER | Written at most every 5 minutes |
| mfa_passed | INTEGER | 0 after the password only |
| ip, user_agent | TEXT NULL | At login |

**`login_attempts`**: `id`, `ip`, `at`, `success`, `stage` (`password` or `totp`). `ip` says who is counted: an IPv4 address, an IPv6
network (/64), or a known browser (`browser:<id>`). See [security §2](security.md#2-admin-authentication).

## Applications and keys

**`applications`**: `id`, `name` (unique), `description`, `created_at`, `updated_at`. One without an active key can be deleted, with its
keys and their monthly totals. Request logs keep its id.

**`api_keys`**

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | Internal |
| app_id | TEXT FK | |
| name | TEXT | A label |
| key_id | TEXT UNIQUE | The public part of the key, used to look it up |
| secret_hmac | TEXT | HMAC-SHA256 of the key with `API_KEY_PEPPER` |
| last4 | TEXT | For display |
| allowed_models | TEXT (JSON) NULL | Models or aliases. NULL means all exposed ones |
| rpm_limit | INTEGER | Requests per minute, default 20 |
| monthly_token_quota | INTEGER NULL | NULL means no limit |
| expires_at, revoked_at | INTEGER NULL | |
| last_used_at | INTEGER NULL | Written at most once a minute |
| created_at | INTEGER | |

**`key_usage_monthly`**: `api_key_id` and `month` (`YYYY-MM`, UTC) as the key, with `requests` and `tokens`. Read once per request for
the quota. Never cleaned up.

## Models

**`models`**

| Column | Type | Notes |
|---|---|---|
| name | TEXT PK | As in Ollama, like `qwen3:1.7b` |
| installed | INTEGER | From the PC's latest list |
| exposed | INTEGER | 0 for a new model. Only exposed ones are served |
| display_name | TEXT NULL | |
| family, parameter_size, quantization, size_bytes, capabilities | NULL | From Ollama |
| context_length | INTEGER | Default 4096. More needs more graphics memory |
| max_output_tokens | INTEGER | Default 1024 |
| default_params | TEXT (JSON) | `{temperature?, top_p?, seed?, think?}` |
| system_prompt | TEXT NULL | For chats |
| last_seen_at | INTEGER NULL | Last list that contained it |
| updated_at | INTEGER | |

**`model_aliases`**: `alias` (key), `model_name`, `updated_at`. A model with an alias cannot be deleted. A requested name is looked up as
an alias first, then as a model.

**Taking over the PC's list:** a new model is added hidden. For a known one, only Ollama's columns change, never the owner's. A model
that is gone gets `installed = 0` and keeps its settings.

## Usage and metrics

### `request_logs`

One row for each request with a valid body. **No prompt or answer is stored here.**

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | The request id, also sent to the client |
| at | INTEGER | Start |
| source | TEXT | `api`, `chat`, `system` (titles). Old rows can have `playground` |
| app_id, api_key_id | TEXT NULL | Without a foreign key, so that a log write cannot fail because of another table |
| requested_model, model | TEXT | What was asked for, and what it stood for (NULL when not found) |
| stream | INTEGER | |
| status, error_code, http_status | | `ok`, `error` or `cancelled` (499) |
| prompt_tokens, completion_tokens | INTEGER NULL | Only for finished requests: Ollama counts at the end |
| queue_ms, ttft_ms, total_ms, load_ms, eval_ms | INTEGER NULL | |
| tokens_per_sec | REAL NULL | |

Indexes: `at`, `(app_id, at)`, `(model, at)`, `(status, at)`.

- **Who writes it:** the hub when a request ends, in one batch with the monthly usage. The app for requests that the hub never accepted.
- **Refusals** get at most about 10 rows per key and minute. Otherwise a program that retries in a loop could use up D1's daily writes
  and lock the owner out.
- **An unfinished request** counts towards the quota with an estimate: about 4 bytes per token of the prompt and of the text so far.
- Rows are written after the response and not retried. A restart of the hub loses those of running requests.

## Chat

**`presets`**: `id`, `name` (unique), `model`, `system_prompt`, `params` (JSON), `created_at`, `updated_at`. At most 100.

**`conversations`**: `id`, `title`, `model`, `preset_id`, `pinned`, `created_at`, `updated_at` (the last message). A chat stays when its
model or preset is deleted.

**`messages`**

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | UUIDv7, which also gives the order |
| conversation_id | TEXT FK | Deleted with the chat |
| role | TEXT | `system`, `user` or `assistant` |
| content | TEXT | |
| reasoning | TEXT NULL | What a thinking model wrote before its answer |
| model | TEXT NULL | For answers |
| status | TEXT | `complete`, `cancelled` or `error` |
| truncated | INTEGER | 1 when older messages were left out |
| request_id | TEXT NULL | Its row in `request_logs`, as long as that exists |
| created_at | INTEGER | |

## Audit

**`audit_log`**: `id`, `at`, `action`, `target_type`, `target_id`, `details` (flat JSON, never secrets), `ip`.

The first part of `action` gives the category:

| Category | Actions |
|---|---|
| Security | `auth.*`: logins, failures, codes, password, sessions |
| Changes | `app.*`, `key.*`, `model.*`, `alias.*` |
| PC | `node.*`: connected, replaced, disconnected, pause, resume |

`details` of a change names the changed fields. A system prompt is only noted as changed or cleared, and the username of a failed login
is never stored. At most 5 connections of a PC per minute are written.

## Durable Object storage (NodeHub)

Key and value. The container keeps the same keys in the table `hub_state`, with one more for the time of the next alarm.

| Key | Value |
|---|---|
| `paused` | `true`, or absent |
| `unload` | A pause still owes an unload |
| `deadlines` | Named deadlines that share the one alarm |
| `nodeInfo`, `inventory`, `metrics` | The latest from the connector |
| `op:<opId>` | A model operation, kept 24 h after its end. Progress is only in memory |

## History on the PC

An SQLite file that the connector writes for the local dashboard (`apps/connector/src/history/`). It holds numbers, model names and
codes, **never** prompts, answers, error texts, application names or keys.

| Table | One row per | Columns |
|---|---|---|
| `requests` | Request that was started on the PC | `ended_at`, `model`, `outcome`, `prompt_tokens`, `completion_tokens`, `first_token_ms`, `total_ms`, `load_ms` |
| `gpu_peaks` | 5 minutes | `bucket_at`, and the highest `util_pct`, `vram_used_mb`, `vram_total_mb`, `temp_c`, `power_w` |

- Kept for 30 days, and at most 200,000 requests.
- Times count from the request's arrival on the PC, so without the queue.
- It never stops an answer: when the file cannot be written, the connector logs that once and tries again.
- A damaged file is renamed to `history.db.broken`, and a new one is started.

## Retention

A cleanup runs every day at 03:00 UTC.

| Data | Kept |
|---|---|
| `request_logs` | 90 days |
| `login_attempts` | 7 days |
| `sessions` | Until they expire, or after 24 h without use |
| `audit_log` | 365 days |
| Chats | Until the owner deletes them |

It deletes at most 10,000 rows a night and goes on the next night, because D1's free plan has a daily limit for writes.

## Migrations

1. Change `schema.ts`.
2. `pnpm db:generate --name <what>` writes a new file in `apps/worker/migrations/`.
3. Read the SQL: some changes rebuild a table in SQLite.
4. `pnpm db:migrate:local`, then run the tests. They use the same files.

A migration only adds ([why](architecture.md#8-deployment-on-cloudflare)). The container applies new ones when it starts.

## The SQLite file of the container

The same tables and migrations as D1 (ADR-024, `apps/server/src/db/`), in the volume `llm-hub-data`.

| | |
|---|---|
| Migrations | Each one completely or not at all. A version that finds an unknown migration refuses to start and changes nothing |
| Safety | WAL mode, and every write is on the disk before it counts |
| Rights | Only the server's user can read the file (`0600`) |
| Disk full | The change is undone, reading goes on, and writing works again when there is room |
| Daily limits | None |

A query holds up the whole server while it runs. Measured on one processor with 1,000,000 log rows: looking up a key takes less than
0.1 ms, a report of one day 4 ms, a report of 90 days 0.5 s.

## Backups

How to make and restore one: [operate](../guides/operate.md#back-up).

| | Cloudflare | Container |
|---|---|---|
| Command | `pnpm db:backup --remote` | `backup` in the container |
| File | `.sql` in `backups/` | `.db` in the volume `llm-hub-backups` |
| Checked before it appears | Loaded into a database in memory and compared | By SQLite, with all references |
| **Not in it** | Sessions, secrets | Sessions, hub state, secrets |

- **The files are private:** they hold chats, the password hash and the encrypted authenticator secret.
- **The secrets are needed, too.** Without the same `TOTP_ENC_KEY` and `API_KEY_PEPPER`, login codes and API keys in a backup do not work.
- `wrangler d1 export` is not used: D1 refuses to load statements above 100 KB, and a chat message can be longer.
- The container can read both kinds of file. Data moves from Cloudflare to the container, not back.
