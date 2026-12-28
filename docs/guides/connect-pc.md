# Connect the PC

**For** owners. **Answers:** how do I connect the PC with the graphics card, which models fit, and what do I do when it does not work?

> **Status:** built, and tested on Windows 11 with an NVIDIA card of 4 GB. **Partial:** the steps for Linux are written from the documentation
> of Docker and NVIDIA and have not been tried. **Planned** (14.2): AMD cards, PCs without a card, and a ready-made image.

You need a site first: [on Cloudflare](deploy-cloudflare.md) or [as a container](deploy-container.md).

## 1. Prerequisites

About 10 GB of free disk space for Ollama and one small model.

**Windows 11**

1. Install the NVIDIA driver for Windows. Install nothing from NVIDIA inside WSL.
2. Install Docker Desktop with the WSL2 backend.

**Linux** (not tried)

1. Install NVIDIA's driver. `nvidia-smi` has to work.
2. Install Docker Engine 28.3.3 or newer with the Compose plugin. Older ones can let other devices in your network reach a port that is meant
   for this PC only ([CVE-2025-54388](https://nvd.nist.gov/vuln/detail/CVE-2025-54388)).
3. Install the NVIDIA Container Toolkit, run `sudo nvidia-ctk runtime configure --runtime=docker`, and restart Docker.

**Check it.** This has to print a table with the name of your card:

```shell
docker run --rm --gpus all nvidia/cuda:12.8.2-base-ubuntu24.04 nvidia-smi
```

## 2. Connect it

Download the project on this PC. It needs neither Node.js nor pnpm.

1. Make the settings file.

   ```shell
   cp infra/node/.env.example infra/node/.env
   ```

2. Set two values in `infra/node/.env`. The [other settings](../reference/configuration.md#3-connector) can stay as they are.
   - `HUB_URL`: the address of your site, with `wss://` at the start and `/node/connect` at the end.
   - `NODE_TOKEN`: the same value as in the cloud.

3. Start Ollama and the connector. The first time, this downloads a few gigabytes.

   ```shell
   docker compose -f infra/node/docker-compose.yml up -d --build
   ```

4. The dashboard of your site now says **Online**. Continue with [your first question](../tutorial/getting-started.md#5-ask-your-first-question).

**Useful commands,** each after `docker compose -f infra/node/docker-compose.yml`:

| Command | Does |
|---|---|
| `logs -f connector` | Shows what the connector does. Never contains tokens or prompts |
| `up -d` | Takes over a changed `.env`. `restart` does not |
| `restart connector` | Connects again after another connector took its place |
| `down` | Stops everything. Models and history stay |

### The page on the PC

`http://localhost:8790` shows every second what the PC is doing, and charts for up to 30 days. It works without internet, only on this PC, and
never shows a question or an answer.

- **Turn it off:** `LOCAL_PAGE=0` in `infra/node/.env`, then `up -d`.
- **The port is taken:** set another `LOCAL_PORT`, then `up -d`. Meanwhile only the page is missing.
- **Delete its history:** `down`, then `docker volume rm llm-hub-history`, then `up -d`.

## 3. Start automatically

- **Windows:** Docker Desktop → Settings → General → "Start Docker Desktop when you sign in to your computer". After a reboot the PC is offline
  until you sign in.
- **Linux:** `sudo systemctl enable docker`.
- **A sleeping PC is offline.** To keep a laptop reachable, turn off sleep on mains power, also for a closed lid.

## 4. Which models fit

The model and its context, the text it keeps in mind, should fit into the graphics memory. Otherwise Ollama runs a part on the processor, which
is much slower, and says nothing. Leave 1–2 GB free besides the size of the download:

| Graphics memory | Download size up to | For example |
|---|---|---|
| 4 GB | about 2.5 GB | The models below |
| 8 GB | about 6 GB | 7–8 billion parameters |
| 12 GB | about 10 GB | 12–14 billion parameters |

Only the row for 4 GB was tried. The others are estimates.

| Model | Size | Good for |
|---|---|---|
| `gemma3:1b` | about 0.8 GB | Fast, simple chat |
| `llama3.2:1b` | about 1.3 GB | General chat |
| `qwen3:1.7b` | about 1.4 GB | A good start. Can think before it answers |
| `qwen3:4b` | about 2.5 GB | Better answers. Tight with 4 GB |

Each model has its own licence. Read it on the model's page in the [Ollama library](https://ollama.com/library).

**Slow first answers** are normal: in a new Ollama container the first one takes over a minute, because the driver prepares code for the card.
Meanwhile, waiting requests can fail with `queue_timeout`.

## 5. Several requests at once

By default the PC answers one request at a time. To change it, set `PARALLEL_REQUESTS` in `infra/node/.env` (1 to 8) and run `up -d`. The
dashboard then shows how many run at once.

- Each request needs graphics memory for its own context.
- Only requests for the same model with the same context length run together.

Measured with `qwen3:1.7b` on a laptop card with 4 GB:

| At once | Context length | Tokens per second, each | Together | Model on the card |
|---|---|---|---|---|
| 1 | 4096 | 113–126 | 113–126 | completely |
| **2** | 4096 | 106–111 | 211–219 | completely |
| 4 | 4096 | 19–27 | 75–109 | **only a part** |
| 4 | 2048 | 87–89 | 344–356 | completely |

With 4 GB and a small model, 2 works well. To check your own setting, run this while the model is loaded. It should say `100% GPU`.

```shell
docker compose -f infra/node/docker-compose.yml exec ollama ollama ps
```

## 6. Use the PC for other work

**Pause** on the dashboard gives the graphics card back: running requests finish, new ones are refused, and all models are unloaded. Without a
pause, an unused model is unloaded after five minutes. Long answers heat a laptop, and a hot card slows itself down.

## 7. Development

How to run everything on one computer is in the [tutorial](../tutorial/getting-started.md). A site has one connector: a second one with the same
token takes the place of the first.

**Check downloads with the real Ollama.** The tests use a stand-in. This downloads `smollm2:135m` (about 270 MB), cancels it once, continues and
deletes it again. Run it after a change to downloads, with Ollama's local port open as in the tutorial. Every line has to say `PASS`.

```shell
pnpm --filter @llm-hub/connector check:download
```

**Update an image.** Images are pinned by digest, so a new tag alone changes nothing. Get the new digest with
`docker buildx imagetools inspect ollama/ollama:<version>`, and write both into the Compose file. For Node, change both `FROM` lines of
`apps/connector/Dockerfile`.

## 8. Troubleshooting

`logs` means `docker compose -f infra/node/docker-compose.yml logs <service>`.

| Symptom | What to check |
|---|---|
| The dashboard says "Offline" | `logs connector`. Close code 4401 means that `NODE_TOKEN` is not the one in the cloud |
| The connector restarts again and again | `logs connector` names the setting that is wrong |
| Very slow answers | `ollama ps` (§5). Stop other programs that use the card, lower the context length, or take a smaller model |
| `localhost:8790` does not open | `up -d` says if the port is taken. Is `LOCAL_PAGE` 0? |
| No GPU numbers | The check in §1 |
| "This PC does not download from …" | The model comes from another server. Allow it with `MODEL_SOURCES` |
| A download does not go on | Disk space, then `logs ollama` |
| `could not open the history file` | Disk space. Answers are not affected |
