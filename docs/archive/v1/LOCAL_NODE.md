> **ARCHIVED: version 1** (phases 0–7, finished 2026-12-21). A frozen copy, kept for history. **Do not follow it
> and do not update it.** What counts now: [docs/README.md](../../README.md).

# Local node (the owner's PC)

Hardware: a laptop with 16 GB RAM and an NVIDIA GPU with 4 GB VRAM.
Tested host: **Windows 11 + WSL2 + Docker Desktop** (BACKLOG D2, checked in Spike C). The Linux
instructions were not tried.

## 1. Prerequisites

1. NVIDIA proprietary driver (check with `nvidia-smi` on the host).
2. Docker Engine + Compose plugin.
3. NVIDIA Container Toolkit, configured for Docker (`nvidia-ctk runtime configure --runtime=docker`,
   restart Docker). Verify: `docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi`
   (any recent CUDA base tag works).
4. On hybrid-graphics laptops, run the desktop on the integrated GPU and use the NVIDIA GPU for compute only
   (NVIDIA PRIME "on-demand" mode). This keeps the 4 GB of VRAM free for models and other work.

**Windows 11 (tested host).** Steps 2 and 3 above are Linux-only. On Windows:
- Install the NVIDIA **Windows** driver only: no Linux driver inside WSL and no Container Toolkit.
  Docker Desktop (WSL2 backend) provides the `nvidia` runtime itself.
- Verify: `docker run --rm --gpus all nvidia/cuda:12.8.2-base-ubuntu24.04 nvidia-smi`.
- Keep bind-mounted project files on the WSL filesystem. Named volumes already live there.
- Plan about 10 GB of disk for the Ollama image (8.6 GB unpacked) and one small model.

Checked on 2026-12-16: driver 621.01 (CUDA 13.5), Docker Desktop 4.97 (engine 29.9.2), Ollama 0.40.22.

## 2. Services (`infra/node/docker-compose.yml`)

Requirements for Claude Code when writing the compose file:

| Service | Requirements |
|---|---|
| `ollama` | Image `ollama/ollama:0.40.22` (checked in Spike C; always pin a version tag, not `latest`). GPU reservation (`deploy.resources.reservations.devices: [{driver: nvidia, count: all, capabilities: [gpu]}]`). Named volume for `/root/.ollama` with the fixed name `llm-hub-ollama` (already holds `qwen3:1.7b`). **No published ports** (optional `127.0.0.1:11434:11434` behind a compose profile `debug`). `restart: unless-stopped`. Healthcheck: `ollama list`. |
| `connector` | Built from `apps/connector/Dockerfile` (multi-stage, Node LTS slim, runs as non-root `node`, `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`). GPU reservation with `capabilities: [gpu, utility]` so `nvidia-smi` works (Docker Desktop also accepts `[gpu]` alone; keep `utility` for Linux). `env_file: .env`. `depends_on: ollama (service_healthy)`. `restart: unless-stopped` (a connector replaced by a newer one stays running without reconnecting, so this does not loop; restart it with `docker compose restart connector`). |

Ollama environment (set on the `ollama` service):

| Variable | Value | Why |
|---|---|---|
| `OLLAMA_MAX_LOADED_MODELS` | `1` | Only one model in 4 GB VRAM |
| `OLLAMA_NUM_PARALLEL` | `1` | One generation at a time (hub concurrency = 1) |
| `OLLAMA_KEEP_ALIVE` | `5m` | Free VRAM soon after use (shared dev machine) |
| `OLLAMA_CONTEXT_LENGTH` | `4096` | Default context; per-request `num_ctx` overrides |
| `OLLAMA_FLASH_ATTENTION` | `1` | Lower KV-cache memory where supported |

Connector environment (`infra/node/.env`, git-ignored; provide `.env.example`):

| Variable | Example | Notes |
|---|---|---|
| `HUB_URL` | `wss://llm-hub.<account>.workers.dev/node/connect` | local: `ws://host.docker.internal:8787/node/connect` (add `extra_hosts: host.docker.internal:host-gateway` on Linux). Must be `wss://`; the connector refuses `ws://` except for `localhost`, `127.0.0.1`, `[::1]` and `host.docker.internal` (SECURITY §8) |
| `NODE_TOKEN` | (secret) | same value as the Worker secret |
| `NODE_ID` | `laptop` | display name |
| `OLLAMA_URL` | `http://ollama:11434` | compose service DNS |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |

The metrics interval is set by the hub in `hello.ack`, not by the connector's environment.

The connector validates this config with zod at startup and exits with a clear message if invalid.

**Running it** (from the repository root; built in task 1.8):

| Command | Does |
|---|---|
| `cp infra/node/.env.example infra/node/.env` | then set `HUB_URL` and `NODE_TOKEN` (the file is git-ignored) |
| `docker compose -f infra/node/docker-compose.yml up -d --build` | build the connector image, start both services |
| `docker compose -f infra/node/docker-compose.yml logs -f connector` | follow the connector (JSON lines; never tokens or prompts) |
| `docker compose -f infra/node/docker-compose.yml restart connector` | reconnect after a replace (close 4000) or a token change |
| `docker compose -f infra/node/docker-compose.yml up -d --build connector` | rebuild after a connector code change |
| `docker compose -f infra/node/docker-compose.yml --profile debug up -d` | also publish Ollama on `127.0.0.1:11434` (a small `alpine/socat` forwarder, so the `ollama` service itself never publishes a port) |
| `docker compose -f infra/node/docker-compose.yml down` | stop and remove the containers; the `llm-hub-ollama` volume and its models stay |

As built: the connector image is `node:26-slim` with only the esbuild bundle (`dist/main.cjs`, owned
by root); no `node_modules`, sources or env files (the build uses an allowlist,
`apps/connector/Dockerfile.dockerignore`). pnpm is installed with npm in the build stage because
Node 25+ no longer ships corepack. Both services keep at most 3 × 10 MB of logs. Checked on the
Windows node (Docker Desktop 29.9, WSL2): `nvidia-smi` is available inside `node:26-slim` with the
`utility` capability, and `host.docker.internal` reaches a `wrangler dev` listening on
`127.0.0.1`. `docker kill` counts as a manual stop (no restart); a connector that exits by itself is
restarted.

## 3. Starting automatically

- `sudo systemctl enable docker` so Docker starts at boot; `restart: unless-stopped` brings the
  services back.
- **Windows:** in Docker Desktop, Settings → General → "Start Docker Desktop when you sign in to your
  computer". Containers start only after the owner signs in, so after a reboot (for example Windows
  Update) the node stays offline until then.
- Laptop sleep = node offline. On AC power, set the lid-close action to "do nothing" and disable
  automatic suspend if the node should stay reachable. The dashboard shows offline otherwise.
  (Windows: Settings → System → Power & battery for sleep, Control Panel → Power Options → "Choose
  what closing the lid does".)

## 4. Recommended models (4 GB VRAM)

Download sizes are approximate (4-bit quantizations from the Ollama library). VRAM in use is higher
than the file size because of the KV cache, which grows with `num_ctx`.

| Model | Approx. size | Use |
|---|---|---|
| `gemma3:1b` | ~0.8 GB | Fastest; simple chat, titles |
| `llama3.2:1b` | ~1.3 GB | General chat |
| `qwen3:1.7b` | ~1.4 GB | Default chat model (`chat-default` alias); supports thinking mode |
| `qwen3:4b` | ~2.5 GB | Better answers; fits only with modest context; use when the GPU is otherwise idle |

Start with: pull `qwen3:1.7b` and `gemma3:1b`, expose both, alias `chat-default → qwen3:1.7b`,
`fast → gemma3:1b`.

**Measured (Spike C, `qwen3:1.7b`, context 4096, flash attention, on AC power):** `100% GPU`, 29/29
layers offloaded, about 1.7 GB of VRAM, 113–122 tokens/s. First token: about 0.02–1.6 s with the
model loaded and about 3.2 s when it has to load first (4 of 4 reloads, also after a container
restart). Ollama reports 3.2 GiB of the 4 GiB as available, so `qwen3:4b` is tight.

**Slow first answers (found in the load test, 7.6).** In a new Ollama container the first answer takes over
a minute, and the first question of a new length can take another 8–23 s. The NVIDIA driver then prepares
code for the GPU and keeps it in `/root/.nv/ComputeCache` (35 MB); the files there have exactly the times of
the slow answers. A restart of the container keeps that folder, but `docker compose down` or a new image
deletes it. Meanwhile, waiting requests can reach the 60 s limit of the queue and fail with `queue_timeout`.

## 5. Sharing the GPU with development work

- **Pause node** (dashboard) before other work on the GPU: new requests get `node_paused`, in-flight ones
  finish, then all models are unloaded. This happens once per pause: a model you load yourself in
  Ollama while paused stays.
- Even without pausing, `OLLAMA_KEEP_ALIVE=5m` unloads idle models.
- If VRAM is insufficient, Ollama silently falls back to partial CPU offload (much slower). The
  dashboard's tokens/sec and VRAM panels make this visible.
- Long generation + compiling heats a laptop: watch `temp_c` on the dashboard; the GPU may throttle.

## 6. Local development loop (everything on the laptop)

1. `pnpm dev` → Worker on `http://localhost:8787` with local D1 + DO, Vite on `:5173` proxying
   `/api`, `/v1`, `/node` to 8787.
2. `docker compose -f infra/node/docker-compose.yml --profile debug up -d ollama ollama-debug-port`
   (Ollama on `127.0.0.1:11434` for the `tsx` connector), or a native Ollama install.
3. `pnpm dev:connector`: copy `apps/worker/.dev.vars.example` to `apps/worker/.dev.vars` and
   `apps/connector/.env.example` to `apps/connector/.env` (both git-ignored), and put the same
   random `NODE_TOKEN` (`openssl rand -base64 48`, at least 32 characters) in both. Without it
   `wrangler dev` answers 500. It runs the connector with `tsx watch`
   against `ws://localhost:8787/node/connect` and `http://localhost:11434`. If the Docker connector is
   also running against the same hub, the newer one replaces it; afterwards bring it back with
   `docker compose -f infra/node/docker-compose.yml restart connector`.
   To run the Docker connector itself against local `wrangler dev`, set
   `HUB_URL=ws://host.docker.internal:8787/node/connect` and the local `NODE_TOKEN` in
   `infra/node/.env`.
4. Create an admin locally: `pnpm admin:create --local`.

### Download check (run it before deploying Phase 5)

The tests use a fake Ollama. This command downloads a real model: `smollm2:135m`, about 270 MB. It
cancels the download after 5 MB, continues it, finishes it and deletes the model again. Your other
models are not touched, and it stops at once if `smollm2:135m` is already installed.

1. Use a stable connection: 270 MB takes about 4 minutes at 1 MB/s, and 45 minutes at 100 KB/s.
2. Start Ollama with its local port:
   `docker compose -f infra/node/docker-compose.yml --profile debug up -d ollama ollama-debug-port`
3. Run `pnpm --filter @llm-hub/connector check:download`. Every line must say `PASS`.
4. Stop both again, if you do not need them:
   `docker compose -f infra/node/docker-compose.yml --profile debug down`

If it stops half-way (`Ctrl+C`, or the connection breaks), run step 3 again: Ollama continues where it
was. Restarting the Ollama container in between may throw the unfinished part away.

State on 2026-12-21: all eight lines passed with the real Ollama (the 270 MB took 273 s).

## 7. Troubleshooting

| Symptom | Check |
|---|---|
| Dashboard says offline | `docker compose logs connector`; token mismatch shows close code 4401 |
| Very slow tokens/sec | `nvidia-smi` on host; model may be partly on CPU (VRAM full) — pause other GPU work, lower `num_ctx`, or use a smaller model |
| `nvidia-smi` missing in connector | GPU reservation must include the `utility` capability |
| Pull stuck | Disk space; `docker compose logs ollama` |
