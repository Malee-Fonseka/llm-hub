# Design

**For** everybody who wants to understand llm-hub before changing or trusting it. **Answers:** why it is built this way.

Each point names its decision record (ADR). They are all in [decisions](decisions.md), with alternatives and consequences.

## The problem

A PC with a graphics card can run useful small models, but only for programs on that PC. Making it reachable from outside usually means
opening a port at home, renting a server, or giving the questions to somebody else's service. llm-hub puts a small door on the internet and
leaves the work on the PC.

## The ideas behind it

**The PC connects outwards** (ADR-004). The connector opens a WebSocket to the cloud and keeps it open. No port is open at home, no domain
name is needed for the PC, and it works behind any router. The open connection also tells whether the PC is online. The price: llm-hub has to
define its own protocol, with reconnecting, cancelling and versions.

**One user per installation** (ADR-016). There is one admin, one PC, and no sign-up. That keeps login, data and code small. Whoever wants to
share it deploys a second one.

**One address for everything** (ADR-003). The web app and all APIs come from the same origin. So cookies can be strict, and no cross-site
rules are needed.

**The hub owns the queue** (ADR-011). One graphics card can do little at once, and somebody has to decide who is next. On Cloudflare, copies of
the app share no memory, so exactly one place holds the connection, the queue and the limits.

**The hub writes the answer's bytes** (ADR-015). An early experiment showed that handling a stream in the Worker costs 5 to 10 times the CPU
time that Cloudflare's free plan allows. So the hub makes the finished format, and the Worker only passes it on.

**OpenAI's format outside, an own format inside** (ADR-008). Existing programs work by changing an address and a key. Details of Ollama never
reach them, so another engine would need only a new adapter in the connector (ADR-005).

**A password is never enough** (ADR-009). The CPU limit allows only a light password hash. So the second factor is mandatory, guessing is
locked out, and API keys are long random secrets.

**Small models are the default, not a limit** (ADR-014, ADR-016). The defaults fit a card with 4 GB on a PC that is also used for other work.
One button gives the card back.

## Why two ways to deploy

| | Cloudflare | Container |
|---|---|---|
| Costs | Nothing, within daily limits | A small machine, and a domain name |
| Who looks after the server | Cloudflare | You: updates, firewall, backups |
| Who can see prompts in the clear | Cloudflare | The provider of the machine |
| Data | D1 | One file on your machine |
| State | Built | [Partial](../ROADMAP.md) |

Native services of every cloud would mean one version per cloud to build and test. One container runs on all of them (ADR-017). Both ways
share the app, the hub's logic, the tables and the tests. Only thin adapters differ (ADR-012).

The container uses an SQLite file, because D1 is SQLite, too: the same tables, migrations and queries work in both. It comes with Node, so
there is nothing to install (ADR-024). Exactly one copy runs, because the queue and the connection are in its memory.

## Why a second dashboard on the PC

A live view through the cloud would use up its free limits, and it would not work without internet. So the web app shows only whether the PC
is online, used and healthy. Details and charts are on a page that the connector serves to its own PC (ADR-020). It holds numbers, never text.

## What it leaves out on purpose

Agents and tools, document search, images, several users or PCs, billing, and a mobile app (ADR-013, ADR-016). Models from cloud providers are
parked. If they come, then only with official API keys, never with the login of a Claude subscription (ADR-010).

## Limits that follow from the design

- **No answers while the PC is off.** Nothing else takes over.
- **A restart of the hub loses running answers** and the counters of requests per minute.
- **The monthly quota is not exact.** Tokens are counted at the end, so accepted requests can go over it.
- **The cloud side sees everything in the clear.** There is no encryption from the browser to the PC. What that means:
  [threat model](../reference/security.md#1-threat-model).

## Measured

With `qwen3:1.7b` on a laptop card with 4 GB:

| What | Result |
|---|---|
| Speed, one request at a time | 113–126 tokens per second |
| Speed, two at a time | About 215 tokens per second together |
| Through a deployed site on Cloudflare, 50 questions in a row | All answered, first word typically after 0.6 s |
| A cancel, from the client to the PC, on Cloudflare | Typically 0.2 s |
| Memory of the container at rest | About 40 MB |
