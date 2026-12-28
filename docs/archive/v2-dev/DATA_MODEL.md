> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Data model

> **Describes what is built today.** Planned changes are in [ROADMAP.md](ROADMAP.md) and come before this
> document; each task updates it. [What counts when](INDEX.md).

Database: **Cloudflare D1** (SQLite), accessed with Drizzle ORM (`apps/worker/src/db/schema.ts`). The container gets the same
tables in [an SQLite file](#the-sqlite-file-of-the-container).
Conventions:

- Primary keys: `id TEXT` holding a UUIDv7, unless noted.
- Timestamps: `INTEGER` UTC epoch **milliseconds**, suffix `_at`.
- Booleans: `INTEGER` 0/1 (Drizzle `mode: "boolean"`).
- JSON: `TEXT` validated with zod on read and write (Drizzle `mode: "json"` + zod).
- Foreign keys declared; `PRAGMA foreign_keys` is on in D1.
- Every column used in a dashboard filter or ordering has an index.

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

### `admin_user` (exactly one row)

The insert is a single `INSERT … SELECT … WHERE NOT EXISTS (SELECT 1 FROM admin_user)`
(`repositories/admin.ts`): a second admin, even from two parallel calls, gets 409 `conflict`.

| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| username | TEXT UNIQUE NOT NULL | |
| password_hash | TEXT NOT NULL | `pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>` |
| totp_secret_enc | TEXT NULL | AES-256-GCM ciphertext `iv.ciphertext` (b64url), key = `TOTP_ENC_KEY` |
| totp_enabled | INTEGER NOT NULL DEFAULT 0 | Must be 1 before any non-auth `/api` route is usable |
| totp_last_counter | INTEGER NULL | Rejects TOTP code replay |
| created_at / updated_at | INTEGER NOT NULL | |

### `recovery_codes`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| user_id | TEXT FK → admin_user.id | `ON DELETE CASCADE` |
| code_hash | TEXT NOT NULL | SHA-256 of the code |
| used_at | INTEGER NULL | |

8 codes generated at TOTP enrollment; shown once. Format and hashing: SECURITY §2 (as built, 2.4).

### `sessions`
| Column | Type | Notes |
|---|---|---|
| id_hash | TEXT PK | SHA-256 (b64url) of the cookie token; the token itself is never stored |
| user_id | TEXT FK → admin_user.id | `ON DELETE CASCADE` |
| created_at | INTEGER NOT NULL | |
| expires_at | INTEGER NOT NULL | absolute expiry: created + 7 days |
| last_seen_at | INTEGER NOT NULL | updated at most every 5 min (saves writes); idle expiry 24 h |
| mfa_passed | INTEGER NOT NULL | 0 after password only (allowed to reach TOTP routes only) |
| ip | TEXT NULL | `CF-Connecting-IP` at login |
| user_agent | TEXT NULL | truncated to 256 chars |

Index: `sessions(expires_at)`.

### `login_attempts`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| ip | TEXT NOT NULL | Who is counted: an IPv4 address, an IPv6 network (`2001:db8:0:1::/64`), or a known browser (`browser:<id>`, SECURITY §2) |
| at | INTEGER NOT NULL | |
| success | INTEGER NOT NULL | Written as 0 before the check, set to 1 when it was right |
| stage | TEXT NOT NULL | `password` \| `totp` |

Index: `login_attempts(ip, at)`, `login_attempts(at)`.

## Applications and keys

### `applications`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| name | TEXT UNIQUE NOT NULL | 1–64 chars |
| description | TEXT NULL | ≤ 500 chars |
| created_at / updated_at | INTEGER NOT NULL | |

An application without an active key can be deleted (ADR-019). One `db.batch` deletes the monthly totals,
the keys and the application, and each statement checks again that no key is active. So the foreign keys
of `api_keys` and `key_usage_monthly` have no cascade. `request_logs` keep the id of a deleted
application. A single key is revoked, not deleted.

### `api_keys`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | internal id |
| app_id | TEXT FK → applications.id NOT NULL | |
| name | TEXT NOT NULL | label, e.g. "laptop script" |
| key_id | TEXT UNIQUE NOT NULL | public 12-char lookup id embedded in the key (see SECURITY) |
| secret_hmac | TEXT NOT NULL | HMAC-SHA256(`API_KEY_PEPPER`, full key), b64url |
| last4 | TEXT NOT NULL | for display only |
| allowed_models | TEXT (JSON array) NULL | names or aliases; NULL = all exposed models |
| rpm_limit | INTEGER NOT NULL DEFAULT 20 | requests per minute (enforced in NodeHub) |
| monthly_token_quota | INTEGER NULL | prompt + completion tokens; NULL = unlimited |
| expires_at | INTEGER NULL | |
| revoked_at | INTEGER NULL | |
| last_used_at | INTEGER NULL | updated at most once per minute per key |
| created_at | INTEGER NOT NULL | |

Indexes: `api_keys(app_id)`, unique `api_keys(key_id)`.

### `key_usage_monthly`
| Column | Type | Notes |
|---|---|---|
| api_key_id | TEXT FK → api_keys.id | composite PK with `month` |
| month | TEXT | `YYYY-MM` (UTC) |
| requests | INTEGER NOT NULL | |
| tokens | INTEGER NOT NULL | prompt + completion |

Upserted after each request (`INSERT … SELECT … FROM api_keys … ON CONFLICT DO UPDATE SET tokens = tokens + ?`),
so a request whose key was deleted while it ran adds nothing and still gets its log row. Read once per
request for the quota check (single-row lookup).

## Models

### `models`
| Column | Type | Notes |
|---|---|---|
| name | TEXT PK | engine model name, e.g. `qwen3:1.7b` |
| installed | INTEGER NOT NULL | from latest inventory |
| exposed | INTEGER NOT NULL DEFAULT 0 | must be 1 to be served |
| display_name | TEXT NULL | |
| family / parameter_size / quantization | TEXT NULL | from engine metadata |
| size_bytes | INTEGER NULL | |
| context_length | INTEGER NOT NULL DEFAULT 4096 | `num_ctx` sent to the engine; bigger uses more VRAM |
| max_output_tokens | INTEGER NOT NULL DEFAULT 1024 | cap for `max_tokens` |
| default_params | TEXT (JSON) NOT NULL DEFAULT '{}' | `{temperature?, top_p?, seed?, think?}` |
| system_prompt | TEXT NULL | default system prompt for chat |
| capabilities | TEXT (JSON array) NULL | from engine, e.g. `["completion","thinking"]` |
| last_seen_at | INTEGER NULL | last inventory containing it |
| updated_at | INTEGER NOT NULL | |

### `model_aliases`
| Column | Type | Notes |
|---|---|---|
| alias | TEXT PK | `^[a-z0-9][a-z0-9.-]{1,47}$`; must not collide with a model name |
| model_name | TEXT FK → models.name NOT NULL | no cascade: a model with an alias cannot be deleted |
| updated_at | INTEGER NOT NULL | |

Resolution order for a requested model string: alias → model name. The resolved model must be
`installed=1` and `exposed=1`.

Sync with the PC's inventory (task 3.2, `services/models.ts`), on `GET /api/models`, before a delete, load
or unload, and when `GET /api/ops/:opId` shows a download or delete that succeeded (task 5.3):
- A new model is added hidden. For a known one only the engine's columns change (`installed`,
  `family`, `parameter_size`, `quantization`, `size_bytes`, `capabilities`), never the owner's.
- A model no longer on the PC gets `installed=0` and keeps its settings and aliases. If it comes back
  it is served again as before, `exposed` included.
- Nothing changes when the hub has never received an inventory. Offline, the hub's last known one is
  used, without touching `last_seen_at`.
- Only differences are written, in one batch. An unchanged model gets a new `last_seen_at` at most
  once an hour.

## Usage and metrics

### `request_logs` (one row per inference request with a valid body)
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | = requestId (also returned to clients as `id` / `x-request-id`) |
| at | INTEGER NOT NULL | request start |
| source | TEXT NOT NULL | `api` \| `chat` \| `system` (titles); older rows can have `playground` (removed in task 9.2) |
| app_id | TEXT NULL | → applications.id (no FK); NULL for non-API sources |
| api_key_id | TEXT NULL | → api_keys.id (no FK); NULL for non-API sources |
| requested_model | TEXT NOT NULL | what the client asked for (alias or name) |
| model | TEXT NULL | resolved model; NULL when the requested one was not found (`model_not_found`) |
| stream | INTEGER NOT NULL | |
| status | TEXT NOT NULL | `ok` \| `error` \| `cancelled` |
| error_code | TEXT NULL | API error code |
| http_status | INTEGER NOT NULL | 499 when the client cancelled |
| prompt_tokens / completion_tokens | INTEGER NULL | from engine counts |
| queue_ms / ttft_ms / total_ms | INTEGER NULL | |
| load_ms / eval_ms | INTEGER NULL | engine timings |
| tokens_per_sec | REAL NULL | completion_tokens / eval seconds |

Indexes: `request_logs(at)`, `request_logs(app_id, at)`, `request_logs(model, at)`,
`request_logs(status, at)`. **No prompt or response content is stored here.**

Written by NodeHub when a request it accepted ends, in one batch with the `key_usage_monthly` upsert;
by the Worker for requests the hub never accepted (ADR-015).

Settled in task 3.1:
- A request gets a row once its body is valid, because only then is there a model name to log. A
  request refused earlier (401, 413, `invalid_request`, `unsupported_parameter`) appears only in the
  Worker's access log.
- `app_id` and `api_key_id` are plain references without a foreign key, so a log write can never fail
  because of another table.

Settled in task 3.6 (`services/usage.ts`, `repositories/usage.ts`):
- **Refusals are limited.** Requests the hub never accepted (`model_not_found`, `model_not_allowed`,
  `quota_exceeded`, `node_offline`, `node_paused`, `rate_limited`, `key_queue_full`, `queue_full`, …) get at most 10 rows
  per key and minute, counted in each Worker isolate, so approximately. The rest are only in the
  access log. D1 Free allows 100,000 written rows a day and counts index entries; over the limit it
  refuses every query until 00:00 UTC, so a client retrying in a loop could lock the owner out.
- **Tokens** are known only for requests that finish: Ollama reports them at the end. A failed or
  cancelled request has NULL tokens here. For the quota it adds an estimate to `key_usage_monthly.tokens`, because the
  PC worked for it: about 4 bytes per token of the prompt and of what was written so far, at most the context length
  and the longest answer that was asked for; 0 when it never reached the PC. So the month of a key can show more
  tokens than its rows. Refusals do not touch `key_usage_monthly`.
- **`http_status`** is the status of what went wrong (API.md table), also when a stream had already
  started with 200. A cancel is 499 with `error_code` `cancelled`.
- **`model`** is also NULL when the model lookup failed (`storage_unavailable`). `queue_ms` of a
  request that never left the queue is the time it waited.
- The month is the UTC month of `at`, the same one the quota check reads.
- Rows are written after the response (`waitUntil`) and not retried: a failed write logs
  `usage.write_failed`, and a hub restart loses the rows of requests in flight. A client that leaves
  before its request reaches the hub leaves no row.

Reading it (task 4.1, `repositories/usage-report.ts`): every query has a range on `at`, so one of the
four indexes applies; a test checks this with `EXPLAIN QUERY PLAN` for every filter combination. A
summary reads every row of its period, and D1 Free allows 5 million read rows a day, so the dashboard
must not refresh long periods often. A page continues after the last row's `(at, id)`
(`audit_log` too), so rows sharing a millisecond are neither skipped nor repeated.

## Chat

### `presets`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| name | TEXT UNIQUE NOT NULL | |
| model | TEXT NOT NULL | model name or alias (no FK) |
| system_prompt | TEXT NULL | |
| params | TEXT (JSON) NOT NULL DEFAULT '{}' | `{temperature?, top_p?, max_tokens?, think?}` |
| created_at / updated_at | INTEGER NOT NULL | |

At most 100 (task 6.4). Chats refer to a preset, so editing one changes their next answers.

### `conversations`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| title | TEXT NOT NULL DEFAULT 'New chat' | |
| model | TEXT NOT NULL | model or alias used by default for new turns (no FK: a chat outlives its model) |
| preset_id | TEXT FK → presets.id NULL | `ON DELETE SET NULL`: a chat stays when its preset is deleted |
| pinned | INTEGER NOT NULL DEFAULT 0 | |
| created_at / updated_at | INTEGER NOT NULL | `updated_at` = the last message; renaming or pinning does not change it |

Index: `conversations(updated_at)`. Chats are pinned or deleted, not archived (task 6.1).

### `messages`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | UUIDv7 gives ordering |
| conversation_id | TEXT FK → conversations.id NOT NULL | `ON DELETE CASCADE` |
| role | TEXT NOT NULL | `system` \| `user` \| `assistant` |
| content | TEXT NOT NULL | |
| reasoning | TEXT NULL | "thinking" text if the model produced it |
| model | TEXT NULL | for assistant messages |
| status | TEXT NOT NULL | `complete` \| `cancelled` \| `error` |
| truncated | INTEGER NOT NULL DEFAULT 0 | for assistant messages: 1 when older messages were left out to fit the context |
| request_id | TEXT NULL | → request_logs.id (no FK: log rows are deleted after 90 days) |
| created_at | INTEGER NOT NULL | |

Index: `messages(conversation_id, id)`.

The Worker inserts user messages before enqueueing; NodeHub inserts the assistant message when the
request ends (ADR-015).

## Audit

### `audit_log`
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| at | INTEGER NOT NULL | |
| action | TEXT NOT NULL | e.g. `auth.login`, `auth.login_failed`, `key.create`, `key.revoke`, `model.pull`, `model.delete`, `node.pause` |
| target_type / target_id | TEXT NULL | |
| details | TEXT (JSON) NULL | never secrets |
| ip | TEXT NULL | |

Index: `audit_log(at)`. The first part of `action` gives the category of an event (`services/audit-actions.ts`;
API.md "Usage & logs"), and code can only write actions that have one. A category filter has no index of
its own: it follows `audit_log(at)` until the page is full. With 20 PC events a day for a year, that is 60 to
3,600 rows for a page of 50; a category with fewer events than a page reads the whole table.

`details` is a flat JSON object whose values are strings (≤ 512 chars), numbers, booleans or null,
checked with zod on write and on read (a row that does not parse is returned with `details: null`).
Node events (written by NodeHub, task 2.1):

| `action` | `ip` | `details` |
|---|---|---|
| `node.connected` | connector's `CF-Connecting-IP` | `{ connectionId, protocolVersion }` |
| `node.replaced` | IP of the newer connector | `{ connectionId }` of the replaced socket |
| `node.disconnected` | — | `{ connectionId, code, wasClean, hadHello }` (a replaced socket also gets one, code 4000) |

Auth events (task 2.4) carry the request's `CF-Connecting-IP` and `target_type = admin`,
`target_id = <admin id>` where the user is known; the list and their `details` are in SECURITY §2.
The attempted username is never stored.

Model events (tasks 3.2, 5.3) carry the request's IP:

| `action` | `target_type` / `target_id` | `details` |
|---|---|---|
| `model.update` | `model` / name | the settings that changed, with their new values; `defaultParams` as JSON text; `systemPrompt` is only `"changed"` or `"cleared"` |
| `model.pull` / `model.delete` | `model` / name | `{ opId }`, when the PC was asked; the outcome is in the operation |
| `alias.set` | `alias` / alias | `{ model }` |
| `alias.delete` | `alias` / alias | — |

Application and key events (task 3.3) are listed in SECURITY §5.

## Durable Object storage (NodeHub)

Key-value via `ctx.storage` (SQLite-backed DO). Not in D1 because it is hub-local and hot.

| Key | Value |
|---|---|
| `paused` | `true`, absent when not paused |
| `unload` | `{ opId? }`: a pause still owes an unload; `opId` once it was sent. Deleted when confirmed or on resume |
| `deadlines` | `{ hello?, opCleanup? }` (epoch ms): named deadlines served by the one DO alarm. A name the hub does not know is dropped |
| `nodeInfo` | `{ nodeId, connectorVersion, protocolVersion, engine: {name, version}, gpu?, maxConcurrency?, connectedAt }` |
| `inventory` | latest `node.inventory` payload |
| `metrics` | latest `node.metrics` payload + receivedAt |
| `op:<opId>` | `{ opId, kind, target, status: running\|succeeded\|failed, error?: {code, message}, startedAt, finishedAt?, connectionId }` (kept 24 h after its end; `error` exactly when failed). Progress is only in memory: it changes twice a second, and each write counts against the daily limit |

## History on the PC

Not in D1: an SQLite file that the connector writes on the PC (task 12.1, `apps/connector/src/history/`). It holds numbers,
model names and codes, **never** prompts, answers, error texts, application names or keys. It is for the local dashboard
(phase 12); the connector's local server reads it (API §5). `PRAGMA user_version` is 1.

**`requests`:** one row for each request that was started on the PC, written when it ends.

| Column | Notes |
|---|---|
| id | INTEGER PK |
| ended_at | epoch ms, by the PC's clock; indexed |
| model | |
| outcome | `stop`, `length`, `cancelled`, `disconnected` (the hub went away) or an error code (PROTO §5) |
| prompt_tokens, completion_tokens | null when Ollama did not say: cancelled, disconnected and failed requests |
| first_token_ms | from its arrival **on the PC**, so without the hub's queue and the way there. Null when there was none |
| total_ms | also from its arrival on the PC |
| load_ms | loading the model; null when unknown |

**`gpu_peaks`:** the highest values of each 5 minutes; a value that the card does not report is null.

| Column | Notes |
|---|---|
| bucket_at | INTEGER PK, start of the 5 minutes, epoch ms |
| util_pct, vram_used_mb, vram_total_mb, temp_c, power_w | |

- **The card is read every 30 s,** also while the hub cannot be reached.
- **Kept for 30 days,** and at most the last 200,000 requests. Older rows are deleted at the start and every hour.
- **It never stops an answer.** When the file cannot be opened or written, the connector logs that once and tries again:
  writing with the next row, opening within an hour.
- **A damaged file** is renamed to `history.db.broken`, in the place of an earlier one, and a new one is started. A file
  with a higher `user_version` comes from a newer connector: it is left as it is, and nothing is stored.

## Retention (daily cron, 03:00 UTC)

| Data | Keep |
|---|---|
| `request_logs` | 90 days |
| `login_attempts` | 7 days |
| `sessions` | until expired, or 24 h without use |
| `audit_log` | 365 days |
| Chat (`conversations`, `messages`) | until the owner deletes them |

Deletes run in batches of 1,000 (`DELETE … WHERE rowid IN (SELECT rowid … LIMIT ?)`, oldest first) and
stop at **10,000 rows a night**; the next night continues. D1 Free allows 100,000 written rows a day
and then refuses every query until 00:00 UTC. Locally a deleted row counts as one write; if D1 also
counts the index entries, a `request_logs` row is 6, so a full night is 60,000 at most. The request
log goes last, so it cannot hold up the small tables. `key_usage_monthly` is never cleaned up, so
quotas do not depend on the request log (task 4.4, `services/retention.ts`).

## Migrations

1. Edit `schema.ts`.
2. `pnpm db:generate --name <what>` → new `NNNN_<what>.sql` in `apps/worker/migrations/` (drizzle-kit
   keeps its snapshots in `migrations/meta/`; wrangler reads only the `.sql` files; Prettier skips
   the folder).
3. Review the SQL by hand (D1 is SQLite: some `ALTER` operations rebuild tables).
4. `pnpm db:migrate:local`, run tests, then deploy (ARCHITECTURE §8): the workflow applies
   it before the new code. From the PC: `pnpm db:migrate:remote`, then `pnpm run deploy`.
   Tests apply the same files to a fresh D1 (`readD1Migrations` in `vitest.config.ts`,
   `applyD1Migrations` in `test/apply-migrations.ts`). Without the local migration, `wrangler dev`
   still runs, but audit writes fail and log `audit.write_failed`.

## The SQLite file of the container

Built (tasks 13.3 and 13.5, ADR-024, `apps/server/src/db/`), in the volume `llm-hub-data` (CONTAINER.md). Tables, migrations,
repositories and retention are the ones above. One table comes in addition, made by the hub and not by a migration:
`hub_state` (`key` TEXT PK, `value` TEXT, JSON) has the keys of [the Durable Object storage](#durable-object-storage-nodehub), and
`alarm`, the time of the next alarm (task 13.4). What differs from D1:

| | In the file |
|---|---|
| Migrations | Applied when the file is opened, each one completely or not at all. Noted in `d1_migrations`, as wrangler does, so a backup from Cloudflare says itself what it has |
| Newer database | A version that finds an unknown migration refuses to start and changes nothing |
| Settings | Foreign keys on; WAL mode; `synchronous = FULL`, so a write is on the disk before it counts |
| Rights | `0600`: only the user of the server can read the file and the two next to it (`-wal`, `-shm`) |
| A second program | Reading goes on. Writing waits up to 5 s, then `database is locked`; the server stands still meanwhile. Several programs that make the same new file at the same moment: one can be refused at once. Start it again |
| Disk full | `database or disk is full`. The change is undone, reading goes on, and writing works again when there is room |
| Daily limits | None |
| `undefined` as a value | Refused, as on D1. Node 26 itself would store NULL |

**Speed.** A query holds up the whole server, running answers too. Measured on one processor with 1,000,000 rows in
`request_logs`: looking up a key, below 0.1 ms; the report of one day, 4 ms; the report of 90 days, 0.5 s. So many requests in 90 days
would be 11,000 a day, more than one PC is likely to answer.

## Backups

`pnpm db:backup --remote` saves the live database as `backups/llm-hub-<date>-<time>.sql`. **Run it weekly
and before every `pnpm db:migrate:remote`.** It only reads. Before the file appears, it is loaded into a
SQLite database in memory and compared with what was read; on any difference there is no file.

- **The files are private:** chats, password hash and encrypted TOTP secret. Git ignores `backups/`. Nothing
  deletes old files.
- **Not in the file:** rows of `sessions` (a restore must not bring back a session that was logged out), and
  the Worker secrets. Keep `TOTP_ENC_KEY` and `API_KEY_PEPPER` in the password manager: Cloudflare never
  shows them again, and without them the login codes and API keys in a backup do not work.
- **Why not `wrangler d1 export`:** it writes each row as one statement. D1 refuses those above 100 KB
  (`SQLITE_TOOBIG`), and a chat message can have 256 KB. The backup writes long texts in pieces.

### Restore: a mistake in the last 7 days

Time Travel (always on, 7 days on the Free plan) puts the **live database back in place**, tables included.
Everything after that moment is gone; the command prints a bookmark that undoes it.

```powershell
pnpm --filter @llm-hub/worker exec wrangler d1 time-travel restore DB --timestamp=2026-12-20T18:00:00Z
```

### Restore: from a backup file

Always into a new, empty database, so the old one stays until the new one works.

1. Create it. If wrangler offers to change `wrangler.jsonc`, answer no.
   ```powershell
   pnpm --filter @llm-hub/worker exec wrangler d1 create llm-hub-restored
   ```
   `--location` chooses the region, for example `weur` or `apac`; without it, the new one is near you.
2. Load the file (the path starts in `apps/worker`). If a statement fails, nothing is loaded.
   ```powershell
   pnpm --filter @llm-hub/worker exec wrangler d1 execute llm-hub-restored --remote --file ../../backups/<file>.sql
   ```
3. In `apps/worker/wrangler.jsonc` change `database_name` to `llm-hub-restored`. Everything else follows from it. If you
   deploy with the workflow, commit the change to your own copy.
4. `pnpm db:migrate:remote` (the backup knows its migrations, so only newer ones run), then
   `pnpm run deploy`.
5. Log in and check the API keys: **a key that was revoked after the backup works again.** Revoke it.
6. Delete the old database in the Cloudflare dashboard when everything works.

Checked with version 1: a backup loaded into a temporary cloud database was read back
identical, and so were a 200 KB message, emoji, a non-Latin script and SQL in a message. A file with a failing
statement changed nothing. Steps 3–6 were not tried.

### Backups of the container

Built (task 13.6); the commands for it are in [CONTAINER.md](CONTAINER.md#4-back-up). Not the SQL text from above: for a database of
270 MB, building that text needed 2 GB of memory. SQLite copies its file with about 50 MB, in less than 2 s.

**`backup`** saves `llm-hub-<date>-<time>.db` in `BACKUP_FOLDER`, while the server goes on.

- It is the database as it was at one moment. The file appears when SQLite has checked it and all references, or not at all.
- It is as private as the files above, and only the server's user can read it (`0600`). Nothing deletes old files.
- **Not in the file:** rows of `sessions`, `hub_state`, and the three secrets. Keep those somewhere else.
- **Copy the files to another machine.** A backup next to the database is lost with it. Nothing makes backups by itself yet.

**`restore <file>`** takes such a file, or a `.sql` file of `pnpm db:backup`. The server has to be stopped.

- The new database is made next to the old one, gets newer migrations, and must have exactly the tables of this version. When
  something is wrong, or the command is killed while it does that, the old database is still in its place. Only then are the
  two exchanged, by giving them other names.
- The old database stays as `<database>.before-<date>-<time>`, with private content: delete it when everything works.
  Until then there has to be room for both.
- **Afterwards:** log in again. A pause is gone. A key that was revoked after the backup works again: revoke it.
- A wrong `TOTP_ENC_KEY` is noticed, and the command warns. A wrong `API_KEY_PEPPER` cannot be noticed: no API key would work.
- A `.sql` file is read into memory as a whole: 86 MB was loaded with 512 MB of memory, 260 MB needed 1 GB. A `.db` file does not.

### Moving from Cloudflare to the container

One way only (D28). Tried with a local Cloudflare database, not yet with a deployed one.

1. Update the Cloudflare installation. The container must have the same version or a newer one.
2. Pause the node in the web app: what is written after the backup does not move.
3. `pnpm db:backup --remote` on the PC, and copy the file to the new machine.
4. Give the container **the same `TOTP_ENC_KEY` and `API_KEY_PEPPER`**. `NODE_TOKEN` may be new, then the PC needs it too.
5. [Restore the file](CONTAINER.md#5-restore-a-backup-or-move-from-cloudflare), then start the server and log in.
6. On the PC, set `HUB_URL` to the new address. Applications need the new address, too; their API keys stay.
7. Delete the Cloudflare installation when everything works.
