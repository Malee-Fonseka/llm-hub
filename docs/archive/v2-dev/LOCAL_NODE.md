> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# The PC (node)

> **Describes what is built today.** Planned changes are in [ROADMAP.md](ROADMAP.md) and come before this
> document; each task updates it. [What counts when](INDEX.md).

How to connect a PC, step by step: the [README](PROJECT_README.md#3-connect-the-pc). Here are the details.

**Tested with** a laptop: Windows 11 with WSL2 and Docker Desktop, 16 GB RAM, an NVIDIA card with 4 GB of graphics memory
(VRAM). It is an example, not a requirement: other NVIDIA cards should work, and more memory allows bigger models. The
Linux steps come from the documentation of Docker and NVIDIA and have not been tried. Other cards, or no card, are
planned (task 14.2).

## 1. Prerequisites

Plan about 10 GB of disk for the Ollama image (8.6 GB unpacked) and one small model.

**Windows 11**

1. Install the NVIDIA driver for Windows. No driver inside WSL and no Container Toolkit: Docker Desktop brings what
   containers need.
2. Install Docker Desktop with the WSL2 backend.
3. Check that a container can use the card. It must print a table with its name:
   `docker run --rm --gpus all nvidia/cuda:12.8.2-base-ubuntu24.04 nvidia-smi`

**Linux** (not tried)

1. Install NVIDIA's proprietary driver; `nvidia-smi` must work.
2. Install Docker Engine with the Compose plugin.
3. Install the NVIDIA Container Toolkit, run `sudo nvidia-ctk runtime configure --runtime=docker`, and restart Docker.
4. Check it with the same command as on Windows.

If a laptop has a second graphics chip, let that one draw the desktop: then all memory of the NVIDIA card is free for
models. On Linux this is PRIME's "on-demand" mode.

Checked with driver 621.01 (CUDA 13.5), Docker Desktop 4.97 (engine 29.9.2), Ollama 0.40.22.

## 2. Services (`infra/node/docker-compose.yml`)

| Service | What it is |
|---|---|
| `ollama` | Runs the models. Image `ollama/ollama:0.40.22`, pinned by digest, with the graphics card and without special rights (SECURITY §12). **It publishes no port:** only the connector reaches it. Its models are in the volume `llm-hub-ollama` |
| `connector` | Connects to your site and passes the work on to Ollama. Built from `apps/connector/Dockerfile`; runs as a normal user, with a read-only file system. It gets the card only to read its load and temperature with `nvidia-smi`. Its history is in the volume `llm-hub-history` |
| `local-page` | Opens the page on the PC, on `127.0.0.1:8790`, and passes requests on to the connector. A service of its own, because Docker does not start one whose port is taken: that must not stop the connector |
| `ollama-debug-port` | Only with `--profile debug`: makes Ollama reachable on `127.0.0.1:11434` of this PC, for development |

The first three restart by themselves when they crash and after a reboot (§3), and keep at most 3 × 10 MB of logs.

**Settings of the connector** (`infra/node/.env`, git-ignored; the example is `infra/node/.env.example`):

| Variable | Example | Notes |
|---|---|---|
| `HUB_URL` | `wss://llm-hub.<account>.workers.dev/node/connect` | Must start with `wss://`. `ws://` is refused, except for a hub on this computer: `localhost`, `127.0.0.1`, `[::1]` and `host.docker.internal` (SECURITY §8) |
| `NODE_TOKEN` | (secret) | The same value as the Worker's secret, at least 32 characters |
| `NODE_ID` | `my-pc` | A name for the logs |
| `OLLAMA_URL` | `http://ollama:11434` | No change needed |
| `MODEL_SOURCES` | (empty) | More places to download models from, besides Ollama's library and Hugging Face: hosts, separated by commas, e.g. `models.example.com,192.168.1.5:5000` |
| `PARALLEL_REQUESTS` | `1` | Requests that the PC answers at once, 1 to 8 (§5). Ollama gets the same number |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `LOCAL_PAGE` | `1` | `0` turns the page on the PC off (below) |
| `LOCAL_PORT` | `8790` | Its port |

A wrong setting stops the connector with a message that names it. How often it reports the load is set by the hub.

**History.** For 30 days the connector keeps numbers about each request (when, which model, tokens, times, how it ended)
and about the graphics card, for the local dashboard. Prompts and answers are never in it, and it does
not leave the PC (DATA_MODEL "History on the PC"). `HISTORY_FILE` says where; the image sets it to `/data/history.db`, and
without the variable nothing is stored. To delete the history, run `down`, then `docker volume rm llm-hub-history`, then
`up -d`.

**Settings of Ollama** (in `docker-compose.yml`). They are chosen for 4 GB and a PC that is also used for other work:

| Variable | Value | Why |
|---|---|---|
| `OLLAMA_MAX_LOADED_MODELS` | `1` | Two models rarely fit |
| `OLLAMA_NUM_PARALLEL` | from `.env` | `PARALLEL_REQUESTS`, so that Ollama and the connector always agree (§5) |
| `OLLAMA_KEEP_ALIVE` | `5m` | Frees the graphics memory soon after use |
| `OLLAMA_CONTEXT_LENGTH` | `4096` | The default; each model has its own value on the Models page |
| `OLLAMA_FLASH_ATTENTION` | `1` | Needs less memory where the model supports it |

**Commands** (in the project folder):

| Command | Does |
|---|---|
| `cp infra/node/.env.example infra/node/.env` | makes the settings file; then set `HUB_URL` and `NODE_TOKEN` |
| `docker compose -f infra/node/docker-compose.yml up -d --build` | builds the connector and starts both; also after an update |
| `docker compose -f infra/node/docker-compose.yml logs -f connector` | follows the connector (JSON lines; never tokens or prompts) |
| `docker compose -f infra/node/docker-compose.yml up -d` | takes over a changed `.env`; `restart` does not read it again |
| `docker compose -f infra/node/docker-compose.yml restart connector` | connects again after another connector took its place (close code 4000) |
| `docker compose -f infra/node/docker-compose.yml --profile debug up -d` | also opens Ollama on `127.0.0.1:11434` |
| `docker compose -f infra/node/docker-compose.yml down` | stops and removes the containers; the models and the history stay |

**Updating an image yourself.** All images from outside are pinned as `name:tag@sha256:…`; Docker then ignores the tag,
so a new tag alone changes nothing. Get the digest of the new version with
`docker buildx imagetools inspect ollama/ollama:<version>` (the first `Digest:` line), write both into
`docker-compose.yml` (for Node: both `FROM` lines of `apps/connector/Dockerfile`), then `up -d --build`. The models stay.

**How the connector image is built:** `node:26-slim` with one bundled file (`dist/main.cjs`, owned by root); no
`node_modules`, sources or settings (an allowlist, `apps/connector/Dockerfile.dockerignore`). `docker kill` counts as
stopped by hand, so nothing restarts it then.

### The page on the PC

`http://localhost:8790` shows what the PC is doing right now, and charts for 1, 7 and 30 days. It works without internet and
has no login: only this PC can open it, and it shows no prompts or answers (SECURITY §12).

- **Turn it off:** `LOCAL_PAGE=0` in `infra/node/.env`, then `docker compose -f infra/node/docker-compose.yml up -d`.
- **The port is taken:** `up -d` says `ports are not available` (Linux: `address already in use`), and only the page is missing.
  Set another `LOCAL_PORT`, then `up -d`.
- **On Linux, use Docker Engine 28.3.3 or newer.** Older ones can let other devices in the network reach a port that is
  bound to `127.0.0.1` ([Docker's documentation](https://docs.docker.com/engine/network/port-publishing/),
  [CVE-2025-54388](https://nvd.nist.gov/vuln/detail/CVE-2025-54388)).
- **Without Docker** (§7), set `LOCAL_PORT` in `apps/connector/.env`. The connector then opens the port itself, on
  `127.0.0.1`. `LOCAL_ADDRESS=0.0.0.0` is for a container only.

## 3. Starting automatically

- **Windows:** in Docker Desktop, Settings → General → "Start Docker Desktop when you sign in to your computer". The
  containers start only after you sign in: after a reboot, for example by Windows Update, the PC is offline until then.
- **Linux:** `sudo systemctl enable docker`.
- **A sleeping PC is offline.** To keep a laptop reachable, let it not sleep on AC power, also with the lid closed.
  Windows: Settings → System → Power & battery, and Control Panel → Power Options → "Choose what closing the lid does".

## 4. Which models fit

The whole model should fit into the graphics memory, together with its context (the text it keeps in mind). Otherwise
Ollama silently runs a part on the processor, which is much slower. As a rule of thumb, leave 1–2 GB free besides the
download size:

| Graphics memory | Download size up to | For example |
|---|---|---|
| 4 GB | about 2.5 GB | the four models below |
| 8 GB | about 6 GB | 7–8 billion parameters |
| 12 GB | about 10 GB | 12–14 billion parameters |

**Only the row for 4 GB was tried.** The others are estimates for the usual 4-bit versions.

| Model | Size | Good for |
|---|---|---|
| `gemma3:1b` | about 0.8 GB | Fast, simple chat |
| `llama3.2:1b` | about 1.3 GB | General chat |
| `qwen3:1.7b` | about 1.4 GB | A good start; can think before it answers |
| `qwen3:4b` | about 2.5 GB | Better answers; tight with 4 GB, so keep the context small |

A good start: download `qwen3:1.7b`, expose it, and create the alias `chat-default` for it.

**Measured** with `qwen3:1.7b` and a context of 4096 on the laptop above: all 29 layers on the graphics card, about
1.7 GB of its memory, 113–122 tokens per second. The first word comes after 0.02–1.6 s, or about 3.2 s when the model has
to be loaded first. Ollama reports 3.2 GiB of the 4 GiB as available.

**Slow first answers.** In a new Ollama container the first answer takes over a minute, and the first question of a new
length can take another 8–23 s. The NVIDIA driver then prepares code for the card and keeps it in
`/root/.nv/ComputeCache`. A restart of the container keeps that folder, but `docker compose down` or a new image deletes
it. Meanwhile, waiting requests can reach the 60 s limit of the queue and fail with `queue_timeout`.

## 5. Several requests at once

By default the PC answers one request at a time and the others wait. If the memory is enough, it can answer several:

1. Set `PARALLEL_REQUESTS` in `infra/node/.env`, for example to `2`.
2. Run `docker compose -f infra/node/docker-compose.yml up -d`. This starts Ollama and the connector again, so the next
   first answers are slow (§4).
3. The dashboard shows "Idle, up to 2 at once". If it does not, update the hub: an older one runs one at a time, and
   `logs connector` says so.

What to expect:

- **Memory:** the model is loaded once, but each request gets a context of its own. With a context length of 4096 and 2
  requests, Ollama reserves 8192. If that does not fit, it can move a part of the model to the processor, which is much
  slower. A smaller context length on the Models page makes room.
- **Speed:** the requests share the card, so each one is slower than alone, but together they are faster (see below).
- **Only the same model with the same context length** runs at the same time. A request for another model waits until the
  running ones have ended. Aliases for the same model count as the same.

**Measured** with `qwen3:1.7b` on a laptop card with 4 GB, through a hub on the same PC:

| At once | Context length | Tokens per second, each | Together | First word, long questions | Graphics memory | Layers on the card |
|---|---|---|---|---|---|---|
| 1 | 4096 | 113–126 | 113–126 | 0.8–1.1 s | 1.7 GB | 29 of 29 |
| 2 | 4096 | 106–111 | 211–219 | 0.9–2.2 s | 2.1 GB | 29 of 29 |
| 4 | 4096 | 19–27 | 75–109 | 1.4–12 s | 2.3 GB | **21 of 29** |
| 4 | 2048 | 87–89 | 344–356 | 0.6–9.8 s | 2.1 GB | 29 of 29 |

Few rounds each: three with answers of 200 tokens, two with long questions (about 2,800 tokens, 1,400 with the context of
2048). With short questions the first word came within 0.5 s.

- **With 4 GB and a model of this size, 2 at once works well.** With a larger model, stay at 1 or try it.
- **4 at once needs the smaller context.** With 4096, Ollama moved 8 of 29 layers to the processor, and all four together
  were slower than one alone.
- **To check your own setting,** run `docker compose -f infra/node/docker-compose.yml exec ollama ollama ps` while the model
  is loaded. It should say `100% GPU`.
- `pnpm load:test … --parallel <n>` measures the speed on your PC. It keeps the card busy for a minute or more without a
  break, and a laptop can get hot: watch the temperature.

## 6. Using the PC for other work

- **Pause** on the dashboard gives the graphics card back: new requests get `node_paused`, running ones finish, then all
  models are unloaded. This happens once per pause: a model that you load yourself in Ollama while paused stays.
- Without a pause, an unused model is unloaded after five minutes.
- When something else uses the graphics memory, a part of the model can end up on the processor: the dashboard then shows
  a lower speed.
- Long answers heat a laptop. The dashboard shows the temperature; a hot card slows itself down.

## 7. Local development (everything on one computer)

1. `pnpm dev`: the Worker on `http://localhost:8787` with a local database, and the web app on `http://localhost:5173`.
   It needs `apps/worker/.dev.vars` and a user, as in the [README](PROJECT_README.md#1-try-it-on-your-computer). Without the
   secrets, the Worker answers 500.
2. Start Ollama with its local port, or install Ollama without Docker:
   `docker compose -f infra/node/docker-compose.yml --profile debug up -d ollama ollama-debug-port`
   (Compose wants `infra/node/.env` to exist: copy the example.)
3. `pnpm dev:connector`: copy `apps/connector/.env.example` to `apps/connector/.env` first, and put the `NODE_TOKEN` of
   `apps/worker/.dev.vars` in it.

A hub has one connector: a second one with the same token takes the place of the first, which then waits. Bring that one
back with `docker compose -f infra/node/docker-compose.yml restart connector`.

To run the connector in Docker against the local Worker, set `HUB_URL=ws://host.docker.internal:8787/node/connect` and the
local `NODE_TOKEN` in `infra/node/.env`.

### Download check

The tests use a fake Ollama. This check downloads a real model: `smollm2:135m`, about 270 MB. It cancels the download
after 5 MB, continues it, finishes it and deletes the model again. Your other models are not touched, and it stops at once
if `smollm2:135m` is already installed. Run it after a change to downloads.

1. Use a stable connection: 270 MB takes about 4 minutes at 1 MB/s, and 45 minutes at 100 KB/s.
2. Start Ollama with its local port, as in step 2 above.
3. Run `pnpm --filter @llm-hub/connector check:download`. Every line must say `PASS`.
4. Stop both again, if you do not need them:
   `docker compose -f infra/node/docker-compose.yml --profile debug down`

If it stops half-way (`Ctrl+C`, or the connection breaks), run step 3 again: Ollama continues where it was. Restarting the
Ollama container in between may throw the unfinished part away.

## 8. Troubleshooting

`logs` means `docker compose -f infra/node/docker-compose.yml logs <service>`.

| Symptom | Check |
|---|---|
| The dashboard says "Offline" | `logs connector`. Close code 4401: `NODE_TOKEN` is not the one in the cloud |
| The connector restarts again and again | `logs connector`: it names the setting in `.env` that is wrong |
| Very slow answers | `nvidia-smi`: when the graphics memory is full, a part of the model runs on the processor. Stop other programs that use the card, lower the context length, or use a smaller model |
| `localhost:8790` does not open | `up -d` again: it says if the port is taken (§2). Is `LOCAL_PAGE` 0 in `.env`? |
| No GPU numbers on the dashboard | The check in §1; the connector's reservation in `docker-compose.yml` must include `utility` |
| `could not open the history file` in `logs connector` | Disk space. Answers are not affected (§2) |
| "This PC does not download from …" | The model name starts with another server; allow it with `MODEL_SOURCES` (§2) |
| A download does not go on | Disk space; `logs ollama` |
