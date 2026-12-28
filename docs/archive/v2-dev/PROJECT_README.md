> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# llm-hub

Use the small language models on your own PC from anywhere: through a web app and an
OpenAI-compatible API.

The PC runs the models on its graphics card. A web app on Cloudflare's free plan is the door to it:
it has the login, the API keys, the chat and the usage numbers. You deploy your own copy; there is no shared service
and no account with us.

> **Status:** version 1 is finished and works on Cloudflare. Version 2 is in progress: the web app
> is smaller now, and the PC has a page of its own. A second way to deploy, [a container for your own
> machine or VM](CONTAINER.md), is built but not tried on a cloud yet. See the [roadmap](ROADMAP.md).

![The dashboard: the PC is online, with today's numbers and the requests per day](../../images/dashboard.png)

**What it does**

- **Dashboard:** is the PC online, how busy its GPU is, and how much was used.
- **API keys:** one application for each script or app, with its own keys, limits and allowed models.
- **Models:** download, load, delete and expose the models on the PC, from the browser.
- **Chat:** saved chats with your models, and presets for their instructions and settings.
- **Pause:** one button gives the GPU back for other work.
- **Page on the PC:** what it is doing right now, and charts for up to 30 days. It also works without internet.

## Is it for you?

**Yes, if** you have a PC with an NVIDIA graphics card, want to use its models from your phone, laptop or scripts, and
do not want to open a port at home.

**No, if** you need one of these:

- **Several users.** One installation is for one person and one PC, by design.
- **Large models.** What fits depends on the graphics memory: about 1–4 billion parameters with 4 GB
  ([more](LOCAL_NODE.md#4-which-models-fit)).
- **Answers while the PC is off or asleep.** There are none, and the web app says so.
- **Tools, images or document search.** It is text in, text out.
- **Privacy from Cloudflare.** The connections are encrypted, but Cloudflare's servers handle the questions and answers
  in the clear and store your chats. What is protected and what is not: [threat model](SECURITY.md#1-threat-model).

Tested on Windows 11 with an NVIDIA card. The steps for Linux are written down but not tried; other graphics cards are
[planned](ROADMAP.md).

## What it costs

Nothing for the hosting: everything fits into Cloudflare's free plan. That plan has daily limits, and when they are
reached, the site stops until 00:00 UTC instead of costing money. One person hardly gets there: an answer writes about
8 database rows, and 100,000 a day are free. Your PC needs electricity while it is on.

## How it works

```mermaid
flowchart LR
  B[Browser] -- "HTTPS, login" --> W
  A[Scripts and apps] -- "HTTPS, API key" --> W
  subgraph Cloudflare["Cloudflare (free plan)"]
    W["Worker<br/>web app and API"] --> H["NodeHub (Durable Object)<br/>queue and connection"]
    W --> D[("D1<br/>database")]
    H --> D
  end
  subgraph PC["Your PC"]
    C[Connector] --> O["Ollama (GPU)"]
  end
  C -- "opens the connection" --> H
```

**The PC only connects outwards.** The connector opens a WebSocket to the cloud and keeps it open. So no
port is open at home, no domain is needed, and it works behind any router.

One question to the API goes like this:

1. The Worker checks the API key, the limits and the model.
2. The NodeHub puts the request in its queue. Chats go first. The GPU answers one request at a time,
   or [more with a stronger card](LOCAL_NODE.md#5-several-requests-at-once).
3. The connector asks Ollama and sends each piece of the answer back as it is written.
4. The NodeHub turns the pieces into the OpenAI format, and the Worker passes them on unchanged.
5. When the caller hangs up, the stop travels the same way back and the GPU is free again.

More: [architecture](ARCHITECTURE.md), [connector protocol](CONNECTOR_PROTOCOL.md),
[database](DATA_MODEL.md), [security](SECURITY.md).

## Pictures

All pictures show made-up data.

**Chat**

![A chat with formatted code and a table](../../images/chat.png)

**Models**

![The models on the PC, with switches to expose them, and their aliases](../../images/models.png)

## Set it up

| Step | Needs |
|---|---|
| 1. Try it on your computer | [Git](https://git-scm.com), [Node.js](https://nodejs.org) 24 or newer, [pnpm](https://pnpm.io/installation), and an authenticator app on your phone |
| 2. Put it in the cloud | The same, and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account |
| 3. Connect the PC | Docker and an NVIDIA graphics card |

Download the code with Git, and run all commands in its folder. On Windows, use PowerShell.

### 1. Try it on your computer

This starts the web app with an empty local database. It needs no account.

```shell
pnpm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
```

Fill in the three values in `apps/worker/.dev.vars`. Make a new random value for each one with:

```shell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Then create the database and your user, and start:

```shell
pnpm db:migrate:local
pnpm admin:create --local
pnpm dev
```

Open <http://localhost:5173>. The first login asks you to add the account to an authenticator app.

The dashboard says that the PC is offline. To answer questions too, start Ollama and the connector:
[local development](LOCAL_NODE.md#7-local-development-everything-on-one-computer).

### 2. Put it in the cloud

1. Log in to Cloudflare and create the database. If wrangler offers to add it to the configuration, say no:
   it is found by its name. It is created near you; `--location` chooses
   [another region](https://developers.cloudflare.com/d1/configuration/data-location/).

   ```shell
   pnpm --filter @llm-hub/worker exec wrangler login
   pnpm --filter @llm-hub/worker exec wrangler d1 create llm-hub
   ```

2. Create the tables and deploy. The output shows the address of your site.

   ```shell
   pnpm db:migrate:remote
   pnpm run deploy
   ```

3. Set the three secrets, each with its own new random value (made as above, not the local ones). Keep them
   in a password manager: Cloudflare never shows them again.

   ```shell
   pnpm --filter @llm-hub/worker exec wrangler secret put NODE_TOKEN
   pnpm --filter @llm-hub/worker exec wrangler secret put API_KEY_PEPPER
   pnpm --filter @llm-hub/worker exec wrangler secret put TOTP_ENC_KEY
   ```

4. Create your user, and check the site from outside.

   ```shell
   pnpm admin:create --remote
   pnpm check:live https://llm-hub.<account>.workers.dev
   ```

5. Open the site and log in.

### 3. Connect the PC

Do this on the PC with the graphics card. If it is another one than in step 1, download the code there too; it needs
neither Node.js nor pnpm.

1. Install the NVIDIA driver and Docker. [PC setup](LOCAL_NODE.md#1-prerequisites) has the details for
   Windows and Linux, and a command that checks whether Docker can use the graphics card.
2. Create the settings file. Set `HUB_URL` to your site's address, starting with `wss://`, and `NODE_TOKEN`
   to the same value as in the cloud. Leave the rest of `HUB_URL` as it is: it ends with `/node/connect`.

   ```shell
   cp infra/node/.env.example infra/node/.env
   ```

3. Start Ollama and the connector. The first time, this downloads a few gigabytes.

   ```shell
   docker compose -f infra/node/docker-compose.yml up -d --build
   ```

4. The dashboard now says **Online**. On the Models page, download `qwen3:1.7b`, expose it, and create the
   alias `chat-default` for it.
5. Try it in the chat. The very first answer can take more than a minute, later ones start within seconds. For the API,
   create an application and a key on the Apps page.
6. On the PC itself, open `http://localhost:8790`. This page shows every second what the PC is doing, and never a question or
   an answer. Other devices cannot open it. [Turn it off or change the port](LOCAL_NODE.md#the-page-on-the-pc).

![The page on the PC: connection, graphics card, running requests, and charts for the last 24 hours](../../images/local-page.png)

Each model has its own licence, which is not the one of llm-hub. Read it on the model's page in the
[Ollama library](https://ollama.com/library) before you use it for more than trying.

## Use the API

Any OpenAI SDK works: change the address and the key.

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

`chat-default` is an alias: you decide on the Models page which model is behind it. For a program that only
accepts the names of OpenAI models, create an alias with such a name, like `gpt-4o-mini`. Supported parameters
and error codes are in [the API document](API.md).

## Keep it up to date

An installation does not update itself, and it does not tell you about new versions yet. Look here from time to time:
an update can close a security hole.

1. Get the new version, and [make a backup](DATA_MODEL.md#backups) of the database.

   ```shell
   git pull
   pnpm install
   pnpm db:backup --remote
   ```

2. Update the database and the site.

   ```shell
   pnpm db:migrate:remote
   pnpm run deploy
   ```

3. Get the new version on the PC too, and build the connector again.

   ```shell
   docker compose -f infra/node/docker-compose.yml up -d --build
   ```

**More comfortable:** with [your own private copy on GitHub](ARCHITECTURE.md#a-private-copy), one button takes over a new
version and another one deploys it. How to
[go back a version](ARCHITECTURE.md#deploying-githubworkflowsdeployyml-task-74) is there, too.

## Why it is built this way

| Decision | Why |
|---|---|
| The PC connects outwards | Nothing at home can be reached from the internet, and an open connection also tells whether the PC is online |
| One Worker serves the web app and all APIs | One address: strict cookies, no cross-site rules, one deployment |
| The NodeHub writes the answer's bytes, the Worker only passes them on | The free plan allows 10 ms of CPU time per request |
| Password plus authenticator app, API keys stored only as hashes | The CPU limit allows only a light password hash, so a password alone is never enough |
| Business logic knows nothing of Cloudflare | It can move: the same app also runs [in a container](CONTAINER.md) |

[All decisions](../../explanation/decisions.md) are written down with their reasons. About 1,400 automatic tests run for every
change, with Cloudflare's own runtime, a real database and the official OpenAI SDK.

**Measured** with a laptop card with 4 GB of graphics memory: `qwen3:1.7b` writes 113–122 tokens per second. Through a
deployed site, 50 questions one after the other were all answered, typically with the first word after 0.6 seconds.

## In this repository

| Folder | What is in it |
|---|---|
| `apps/worker` | The Worker, the NodeHub and the database |
| `apps/server` | The same for a container on your own machine or VM |
| `apps/web` | The web app (React) |
| `apps/connector` | The service on the PC |
| `packages/protocol` | The messages between cloud and PC, checked on both sides |
| `infra/node` | Docker setup for the PC |
| `infra/server` | Docker setup for the container, with HTTPS |
| `docs` | Design, API, security and the [roadmap](ROADMAP.md). [Where to start](INDEX.md) |

## Contributing, security, licence

- **Questions, mistakes and ideas:** [CONTRIBUTING.md](../../../CONTRIBUTING.md).
- **A security problem:** please report it [privately](../../../.github/SECURITY.md), not in an issue.
- **Licence:** [MIT](../../../LICENSE).
