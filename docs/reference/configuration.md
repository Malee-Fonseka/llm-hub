# Configuration

**For** owners and contributors. **Answers:** which settings exist, where each one goes, and what its default is.

> **Status:** describes what is built.

A wrong setting stops the connector or the container with a message that names the setting, never its value. On Cloudflare, the APIs
answer 500 until it is right. Settings files are ignored by Git.

| I want to set up | Section |
|---|---|
| The cloud side on Cloudflare | §1 |
| The cloud side as a container | §2 |
| The PC | §3, §4 |
| The buttons of a private copy on GitHub | §5 |

Models, limits of API keys, aliases and presets are not here: they are set in the web app.

## 1. Cloudflare

Three secrets. For the deployed site: `wrangler secret put <name>`. For local development: `apps/worker/.dev.vars`, made from
`.dev.vars.example`.

| Secret | Value |
|---|---|
| `NODE_TOKEN` | At least 32 characters. The PC gets the same one |
| `API_KEY_PEPPER` | 32 random bytes in base64 |
| `TOTP_ENC_KEY` | 32 random bytes in base64 |

How to make them, and what happens when one changes: [security §7](security.md#7-secrets). Names and bindings are in
`apps/worker/wrangler.jsonc` and need no change.

## 2. Container

File: `infra/server/.env`, made from `.env.example`. Compose passes it on to the two containers.

| Setting | Value |
|---|---|
| `DOMAIN` | The site's domain name, without `https://` |
| `NODE_TOKEN`, `TOTP_ENC_KEY`, `API_KEY_PEPPER` | As in §1 |

The server program itself reads these. The image and the Compose file set them, so they matter only when you run the program without Docker:

| Setting | Default | In the image |
|---|---|---|
| `PUBLIC_URL` | none | `https://<DOMAIN>`. `http://` is only for `localhost` |
| `DATABASE_FILE` | `llm-hub.db` | `/data/llm-hub.db` |
| `BACKUP_FOLDER` | `backups` | `/backups` |
| `HOST` | `127.0.0.1` | `0.0.0.0`. Never publish this port ([security §8](security.md#8-http-security-headers)) |
| `PORT` | `8080` | `8080` |

## 3. Connector

File: `infra/node/.env`, made from `.env.example`. After a change run `docker compose -f infra/node/docker-compose.yml up -d`; `restart` does
not read the file again. For development without Docker the file is `apps/connector/.env`.

| Setting | Default | Notes |
|---|---|---|
| `HUB_URL` | none | `wss://<your site>/node/connect`. `ws://` only for this computer |
| `NODE_TOKEN` | none | The same as in the cloud |
| `NODE_ID` | none | A name for the dashboard and the logs |
| `OLLAMA_URL` | `http://ollama:11434` | |
| `PARALLEL_REQUESTS` | `1` | 1 to 8. Ollama gets the same number. [What to expect](../guides/connect-pc.md#5-several-requests-at-once) |
| `MODEL_SOURCES` | empty | More hosts to download models from, separated by commas |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `LOCAL_PAGE` | `1` | `0` turns the local dashboard off |
| `LOCAL_PORT` | `8790` in Docker | Its port. Empty without Docker: no page |
| `LOCAL_ADDRESS` | `127.0.0.1` | `0.0.0.0` is for a container only. Compose sets it |
| `HISTORY_FILE` | `/data/history.db` in Docker | Empty: no history is stored |

## 4. Ollama

Set in `infra/node/docker-compose.yml`, for a card with 4 GB on a PC that is also used for other work.

| Setting | Value | Why |
|---|---|---|
| `OLLAMA_MAX_LOADED_MODELS` | `1` | Two models rarely fit |
| `OLLAMA_NUM_PARALLEL` | `PARALLEL_REQUESTS` | Always the same as the connector's |
| `OLLAMA_KEEP_ALIVE` | `5m` | Frees the graphics memory soon |
| `OLLAMA_CONTEXT_LENGTH` | `4096` | Each model has its own value in the web app |
| `OLLAMA_FLASH_ATTENTION` | `1` | Needs less memory |

**Volumes on the PC:** `llm-hub-ollama` (models) and `llm-hub-history`. **In the container path:** `llm-hub-data` (database), `llm-hub-backups`
and `llm-hub-certificates`.

## 5. Private copy on GitHub

Settings → Secrets and variables → Actions:

| Name | Kind | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Secret | Token with the role Editor on the Worker `llm-hub`, and D1 Edit |
| `CLOUDFLARE_ACCOUNT_ID` | Variable | From the Cloudflare dashboard |
| `APP_URL` | Variable | `https://llm-hub.<account>.workers.dev`, without a path |

## 6. Fixed limits

Constants in the code, mostly in `apps/worker/src/hub/config.ts`. There is no setting for them.

| Limit | Value |
|---|---|
| Waiting requests, of which one API key | 8, 4 |
| Requests at once | At most 8 |
| Wait in the queue | 60 s |
| First token | 120 s, loading the model included |
| Silence during an answer | 30 s |
| One request in total | 10 min |
| Unread text, one answer and all | 4 MB, 32 MB |
| Longest answer | 1 MB |
| Open model operations | 10 |
| Sessions | 7 days, or 24 h without use |
| Kept data | [Retention](data-model.md#retention) |
