# llm-hub

Use the language models on your own PC from anywhere, through a web app and an OpenAI-compatible API.

Your PC runs the models on its graphics card. A small app in the cloud is the door to it: it has the login, the API keys, the chat and the
usage numbers. You deploy your own copy. There is no shared service and no account with us.

> **Development is on hold since 2026-12-28.** Running llm-hub on Cloudflare works and is complete. The second way, a container on your own
> machine, is built but not ready for real use. [Roadmap](docs/ROADMAP.md)

## Status

| Part | Status |
|---|---|
| Web app: login with a second factor, dashboard, API keys, models, chat, logs | **Built** |
| OpenAI-compatible API: list of models and chat completions, with streaming | **Built** |
| PC side: Ollama and the connector, on Windows with an NVIDIA card | **Built** |
| Local dashboard on the PC, also without internet | **Built** |
| Deployment on Cloudflare's free plan, by hand or from a private copy on GitHub | **Built** |
| Deployment as a container on your own machine | **Partial:** security audit open, not tried on a cloud |
| PC side on Linux | **Partial:** steps written, not tried |
| Guided setup, ready-made images, releases, AMD cards, guides for AWS, Azure and GCP | **Planned** |

The full list, and what is not planned, is in the [roadmap](docs/ROADMAP.md#status-at-a-glance).

## Is it for you?

**Yes, if** you have a PC with an NVIDIA card and want to use its models from your phone, laptop or scripts, without opening a port at home.

**No, if** you need several users, large models on a small card, tools, images or document search, or answers while the PC is off. Also, the
connections are encrypted, but the cloud side handles questions and answers in the clear and stores your chats:
[what is protected and what is not](docs/reference/security.md#1-threat-model).

## How it works

```
Browser, scripts ──HTTPS──▶ App and hub in the cloud ◀──WebSocket── Connector ──▶ Ollama (GPU)
                            login, keys, queue, chats               └────── your PC ──────┘
```

The PC opens the connection, so it works behind any router and no port is open at home. A request goes to the hub, which checks its limits and
puts it in a queue. The connector asks Ollama and sends the answer back piece by piece. When the caller hangs up, the graphics card stops, too.
More: [design](docs/explanation/design.md).

## Get started

1. **Try it on your computer:** [your first answer](docs/tutorial/getting-started.md). No account needed.
2. **Put it online:** [on Cloudflare](docs/guides/deploy-cloudflare.md), or [as a container](docs/guides/deploy-container.md) to try that out.
3. **Connect the PC:** [guide](docs/guides/connect-pc.md), with the models that fit your card.
4. **Look after it:** [backups, updates, secrets](docs/guides/operate.md).

**Costs:** nothing for the hosting on Cloudflare. When a daily limit of its free plan is reached, the site stops until 00:00 UTC instead of
costing money. A machine of your own for the container can cost money.

## Use the API

Create an API key in the web app, then use any OpenAI SDK with your own address:

```python
from openai import OpenAI

client = OpenAI(base_url="https://llm-hub.<account>.workers.dev/v1", api_key="llmh_...")
answer = client.chat.completions.create(
    model="chat-default",
    messages=[{"role": "user", "content": "Say hello"}],
)
print(answer.choices[0].message.content)
```

What is supported, streaming and errors: [API reference](docs/reference/api.md).

## Repository

| Folder | Holds |
|---|---|
| `apps/worker` | The app and the hub, and what Cloudflare needs |
| `apps/server` | What the container needs instead |
| `apps/web` | The web app |
| `apps/connector` | The service on the PC, with its local page |
| `packages/protocol` | The messages between hub and connector |
| `infra` | Compose files for the PC and for the container |
| `docs` | [All documentation](docs/README.md): tutorial, guides, reference, decisions, roadmap |

TypeScript everywhere: Hono, Drizzle and SQLite, React, and Ollama for the models.

## Contribute, report, licence

- **Change something:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Report a security problem:** [privately, please](.github/SECURITY.md)
- **Licence:** [MIT](LICENSE). Each model has its own licence.
