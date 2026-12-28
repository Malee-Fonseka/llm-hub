# 01 — Compare with similar platforms

**Status:** accepted 2026-12-23, [task 9.1](../ROADMAP.md), on hold until version 2 is built · **Added:** 2026-12-22 · **Effort:** small

## The idea

Choose a set of existing platforms that do something similar, and evaluate them against llm-hub.

## Why it is needed

- To know what llm-hub does better, and whether it is worth offering as a product.
- To find missing features that people expect.
- To explain honestly in the README when somebody should use something else.

## Feasibility

Feasible, without any code. Candidates from a first search:

| Platform | Why compare |
|---|---|
| [OllaBridge](https://pypi.org/project/ollabridge/) | The closest design found: the PC also connects outwards over a WebSocket, with an OpenAI-compatible API |
| [LM Link](https://lmstudio.ai/docs/lmlink) (LM Studio) | Very easy remote access to models on another computer. Tied to LM Studio; the pages found call it a preview |
| [Pangolin](https://docs.pangolin.net/manage/ai/overview) | Remote access with an AI gateway, virtual API keys, budgets and usage |
| [Open WebUI](https://docs.openwebui.com/) | A much richer chat; users and API keys. Remote access has to be arranged separately |
| LiteLLM | Strong API key, limit and cost management. Remote access has to be arranged separately |

A second search on 2026-12-23 found smaller projects with a design closer to llm-hub than most of these:

| Platform | What their pages say |
|---|---|
| [ModelRelay](https://github.com/ericflo/modelrelay) | Workers connect out over a WebSocket; queue, streaming, cancelling, API keys, dashboard. MIT |
| [ollama-relay](https://github.com/symphonic-navigator/ollama-relay) | Nodes connect out over a WebSocket to a relay on a rented server; keys and usage per user. AGPL-3.0 |
| [41tunnels](https://www.41tunnels.com/) | Free relay for one's own Ollama; can be self-hosted. AGPL-3.0 |

Suggested to try: ModelRelay and ollama-relay, both with Docker. The others only by reading.

First impression, to be tested: remote access alone or API keys alone do not make llm-hub special. The
combination might: $0 hosting, no open ports at home, and keys, usage, model management and chat in one
small app.

## Expected development path

1. Agree on the criteria, for example: cost, setup steps, open ports, API keys and limits, usage data, model
   management, chat, privacy (who can see the prompts), licence, how actively it is maintained.
2. Read the official documentation of each candidate, and install the two or three closest ones.
3. Write the result as one table with a short conclusion, and note useful gaps as new ideas here.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Is the comparison only for the owner, or a public page in the documentation?
- Which candidates should be installed, and not only read about?
