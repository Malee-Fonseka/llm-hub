# Roadmap

**For** everybody. **Answers:** what was built, in which order and why, what exists today, and what is left.

> **Development is on hold since 2026-12-28.** The Cloudflare path is complete and usable. The container path is built, but its security audit
> is open. Making the setup easier (phase 14) has not started. [Where work continues](#where-work-continues) says what comes first.

## The goal

Let a person use the language models on their own PC from anywhere, through a web app and an OpenAI-compatible API, without opening a port at
home and without paying for hosting.

It is built in two versions:

| Version | Goal | Phases | State |
|---|---|---|---|
| **1** | An app that works for one person on Cloudflare | 0–7 | Finished 2026-12-21 |
| **2** | A product that strangers can deploy for themselves, on Cloudflare or as one container on any machine | 9–14 | On hold. Phases 9–12 built, 13 nearly, 14 not started |

## Status at a glance

**Built** means that it works, has tests and is documented. **Partial** names what is missing. **Planned** means that there is no code yet.

| Part | Status | Missing |
|---|---|---|
| Web app: login with a second factor, dashboard, applications and keys, models, chat and presets, logs | **Built** | |
| OpenAI-compatible API: list of models, chat completions, streaming | **Built** | |
| Connector on the PC: requests, model downloads, pause, parallel requests | **Built** | |
| Local dashboard on the PC | **Built** | |
| Cloudflare: deployment by hand, backups, private copy with Update and Deploy buttons | **Built** | Restoring a file into a live site was tried only in part |
| PC side on Windows with an NVIDIA card | **Built** | |
| PC side on Linux with an NVIDIA card | **Partial** | The steps are written, but nobody has tried them |
| Container for your own machine | **Partial** | Security audit (13.9). Never run on a cloud, with a real domain name, or on real ARM hardware (14.4) |
| AMD cards, PCs without a card, image of the connector without building | **Planned** | 14.2 |
| Guided setup for Cloudflare | **Planned** | 14.1 |
| Releases with version numbers, changelog and ready images | **Planned** | 14.3 |
| Guides for AWS, Azure and GCP | **Planned** | 14.4, on hold until the accounts exist |
| Notice about new versions, one procedure for updating | **Planned** | 14.5 |
| Comparison with similar platforms | **Planned** | 9.1 |
| Several users or PCs, agents and tools, document search, images, mobile app, billing | **Not planned** | [Out of scope](#not-planned) |

---

# What was built

## Version 1: an app for one person

### Phase 0 — Foundation and spikes

**Goal:** a repository with checks, and proof that the three risky assumptions hold before anything is built on them.
**Status:** built.

- One repository for the Worker, web app, connector and shared protocol, with type checks, linting, tests and CI
- **Spike: streaming.** An answer can travel from the PC through a Durable Object to the client, and a cancel travels back. Handling the stream in
  the Worker costs too much CPU time, so the hub writes the finished bytes (ADR-015)
- **Spike: password hashing.** The free plan allows only a light hash, so the second factor became mandatory (ADR-009)
- **Spike: graphics card.** Ollama can use it inside Docker

### Phase 1 — Connection to the PC

**Goal:** a request in the cloud is answered by the graphics card on the PC, with streaming and cancelling.
**Status:** built.

- A protocol with a schema for every message, used by both sides
- The connector: outgoing connection, reconnecting, requests to Ollama, list of models, GPU numbers
- The hub: one connection, a queue, time limits, errors when the PC goes away
- A Compose file for Ollama and the connector

### Phase 2 — Login

**Goal:** only the owner gets in.
**Status:** built.

- One admin, created with a command; password and authenticator app; recovery codes
- Sessions, CSRF protection, lockout after wrong attempts, audit log, security headers
- The first pages of the web app

### Phase 3 — Applications, API keys and the public API

**Goal:** scripts and apps can use the models with the official OpenAI SDKs.
**Status:** built.

- Applications with keys that can be limited, expire and be revoked
- `/v1/models` and `/v1/chat/completions`; models are served only when the owner exposes them; aliases
- A log of every request without its text, and monthly quotas
- Contract tests with the real OpenAI SDK

### Phase 4 — Dashboard

**Goal:** see at a glance whether the PC is online and what is used.
**Status:** built, made smaller in phase 9.

- State of the PC, numbers of today, requests per day
- Pause, which gives the graphics card back
- Nightly deletion of old data

### Phase 5 — Model management

**Goal:** no terminal is needed to change models.
**Status:** built.

- Download with progress and cancel, delete, load and unload
- Settings for each model: limits, defaults, system prompt

### Phase 6 — Chat

**Goal:** a chat with one's own models that feels familiar.
**Status:** built.

- Streaming, stop, new answer, editing the last message, search, pinned chats, automatic titles
- Presets for instructions and settings
- Long chats are cut to what fits into the model's context, and the web app says so

### Phase 7 — Hardening

**Goal:** safe and robust enough for daily use.
**Status:** built. **Version 1 finished on 2026-12-21.**

- A security checklist that tests prove, and tests that fail when a log contains a secret or private text
- Backups that are checked, and deployment by a workflow
- Error pages, keyboard use, contrast, and a load test

*Phase 8, models from cloud providers, was never started. It is [parked](#not-planned).*

## Version 2: a product for others

### Phase 9 — Simplify

**Goal:** remove what is not useful before it is audited, documented and moved to a second platform.
**Status:** built, except 9.1.

- [ ] **9.1** Comparison with similar platforms: moved to the end, see [below](#phase-14--easy-deployment)
- [x] **9.2** Playground removed
- [x] **9.3–9.4** Smaller dashboard; GPU samples are no longer stored in the cloud
- [x] **9.5** Applications can be deleted instead of archived
- [x] **9.6–9.7** Logs with tabs, filters and errors in plain words
- [x] **9.8** Aliases explained where they are used
- [x] **9.9** Unused table and column removed

### Phase 10 — Audit and go public

**Goal:** strangers may read and use the code, and nothing in it belongs to one person or installation.
**Status:** built. **Public since 2026-12-26.**

- [x] **10.1** Threat model for a product
- [x] **10.2–10.3** Security audit of the app on Cloudflare; every finding fixed with a test, or accepted with a reason
- [x] **10.4** No settings of an installation in the repository
- [x] **10.5** Licence, README, contributing, how to report a security problem
- [x] **10.6** Private copies with an Update and a Deploy button
- [x] **10.7** Published as a new repository

### Phase 11 — Several things at once

**Goal:** known behaviour when things happen together, and more than one request at a time for cards that can do it.
**Status:** built on 2026-12-27.

- [x] **11.1** Tests for everything that can happen together
- [x] **11.2** `PARALLEL_REQUESTS`, one setting for hub, connector and Ollama. The default stays 1
- [x] **11.3** One busy API key cannot keep the others out
- [x] **11.4** Measured with 1, 2 and 4 requests at a time ([results](guides/connect-pc.md#5-several-requests-at-once))

### Phase 12 — Local dashboard

**Goal:** a page on the PC that shows what happens right now, also without internet.
**Status:** built on 2026-12-27.

- [x] **12.1** History of numbers on the PC, for 30 days
- [x] **12.2** A small read-only server, for this PC only
- [x] **12.3** The page: live GPU, models and requests, and charts
- [x] **12.4** On by default, with a setting to turn it off

### Phase 13 — Container

**Goal:** the same app without Cloudflare, in one container.
**Status:** partial. 13.9 is open.

- [x] **13.1** Spike: the hub works on Node with the unchanged connector
- [x] **13.2** What differs between platforms sits behind interfaces
- [x] **13.3** An SQLite file as the database, with the same tables and migrations
- [x] **13.4** The hub on Node
- [x] **13.5** The server: settings, web app, proxy, cleanup, stopping
- [x] **13.6** Commands for the admin, backup and restore. Data can move from Cloudflare to the container
- [x] **13.7** The same tests on both paths, in CI
- [x] **13.8** Image and Compose file with automatic HTTPS, tested on a PC
- [ ] **13.9** Security audit of the container path

---

# What is left

In this order. A task is done when its code has tests, `pnpm typecheck && pnpm lint && pnpm test` pass, and its documents and the status
tables here and in the README are updated.

### Phase 13 — the rest

**13.9 Security audit of the container path.** As in 10.2, for what is new: the proxy and claimed addresses, HTTPS, secrets and files on the
machine, open ports, base images, the server's dependencies, and limits for connections and memory. Also more iterations for the password hash: today's
number comes from Cloudflare's CPU limit, which the container does not have.
*Done when* no finding of high severity is open.

### Phase 14 — Easy deployment

**Goal:** a stranger gets from nothing to the first answer with one short page.
**Status:** planned. Nothing is started.

| Task | Result | Approach | Needs |
|---|---|---|---|
| **14.1** Setup command | `pnpm hub:setup` creates the database, secrets, tables, deployment and user in one guided run | Can be repeated, and never replaces an existing secret by itself. Tested with a stand-in for wrangler, then with a second account | |
| **14.2** PC setup without building | A ready connector image, and variants for NVIDIA, AMD and no card | Without a card, the dashboards show "no GPU data" and no error. AMD has to be tried by somebody who has one | |
| **14.3** Releases | Version numbers, a changelog, published images for x86 and ARM | One number for all parts. A workflow publishes when a version tag is pushed. Pinned images, actions and packages are updated by hand first. Licence texts go into the images | 14.2 |
| **14.4** Cloud guides | One common page, and a short one each for AWS, Azure and GCP | Each followed on a real account. The first real certificate, firewall and small machine. **On hold until the accounts exist** | 13.9, 14.3 |
| **14.5** Updating | One procedure for each path: backup, new version, check, way back | The dashboard shows the versions of hub and connector, and says when they do not fit. No automatic call to an outside server | 14.3 |
| **9.1** Comparison | `docs/COMPARISON.md`: who should use what, and what llm-hub lacks | Agreed criteria, official sources with dates. Gaps become ideas, not tasks | 14.5 |
| **14.6** Documentation | Every aspect is documented | What exists was rewritten on 2026-12-28. Left: what 14.1 to 14.5 add | 14.1–14.5, 9.1 |
| **14.7** Trial | Somebody who does not know llm-hub deploys it with the documentation alone | Watch without helping, then fix what stopped them | 14.6 |
| **14.8** Audit of version 2 | Everything built since 10.2 is checked, on both paths | As 10.2, starting from the threat model | all |

*Done when* somebody new gets an answer from their own PC through their own deployment, on Cloudflare and on one machine, and the audit has no
open finding of high severity.

## Where work continues

1. **13.9,** because the container should not be used on the open internet before.
2. **14.1** and **14.2,** in any order. They do not depend on 13.9.
3. The rest of phase 14, in the order of the table.

## Decisions for the open tasks

Earlier ones are in the [archive](archive/v2-dev/BACKLOG.md#2-decisions). A default counts until the maintainer says something else.

| # | Task | Question | Answer |
|---|---|---|---|
| **D30** | 14.4 | Which cloud first, and who pays for the trials? | **Open: the maintainer has to choose** before anything is created. Suggested: GCP, because one small machine can stay free |
| D16 | 9.1 | Is the comparison public? | Default: yes, with a date, and only what was checked |
| D20 | 13.9, 14.8 | Are findings of an audit public? | Fixed ones, yes. Open ones never go into a file here: the maintainer is told directly |
| D31 | 14.2 | macOS for the PC side? | Default: no, because Docker on a Mac cannot use its graphics chip |
| D32 | 14.3 | Where are images published? | Default: GitHub's container registry |
| D33 | 14.4 | Oracle Cloud? | Default: not promised. It should work, untested |
| D34 | 14.6 | Where is the documentation read? | Default: in `docs/` on GitHub. A website can come later |
| D35 | 14.3 | Does Dependabot open pull requests? | No: its settings would do the same in every private copy |

**Only the maintainer can:** review and commit, create accounts and machines on the clouds with a spending limit (14.4), allow the publishing of
images (14.3), and find somebody for the trial (14.7).

## Not planned

- **Parked:** models from cloud providers (8.1–8.3, ADR-010). Not to be started or proposed unless the maintainer brings it up.
- **Out of scope:** several users or PCs in one installation, agents and tool calling, document search and embeddings, images, a mobile app, billing,
  and moving data from a container back to Cloudflare.

## Where the details are

| What | Where |
|---|---|
| Why something was decided | [Decisions](explanation/decisions.md) |
| How each task of version 1 was built | [archive/v1](archive/v1/README.md) |
| How tasks 9.2–13.8 were built | [archive/v2-dev](archive/v2-dev/README.md) |
| Where the plans for version 2 came from | [ideas](ideas/README.md) |

Numbers of tasks, decisions and phases are never used twice. A new phase starts at 15, a new decision at D36.
