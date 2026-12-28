> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Roadmap — version 2

**Goal:** turn llm-hub from an app for one person into a product that others can deploy for themselves, on Cloudflare
or in one container on AWS, Azure or GCP.

Work top to bottom, one task at a time (CLAUDE.md "How to work"). The approach, open decisions and owner-only
actions of each task are in [BACKLOG.md](BACKLOG.md); the reasons are in [DECISIONS.md](../../explanation/decisions.md) (ADR-016 to
023). Version 1 (tasks 0.1–8.3) is in the [archive](../v1/ROADMAP.md); its numbers are not used again.

**Definition of done (every task):** plan approved → code and tests → `pnpm typecheck && pnpm lint && pnpm test`
green → documents about today updated in the same change → task ticked → left uncommitted for review.

| Phase | Result |
|---|---|
| 9 Compare and simplify | A smaller app, and a clear idea of what makes it worth using |
| 10 Audit and go public | The product is public; an installation runs from its owner's private copy |
| 11 Concurrency | Safe and configurable parallel requests |
| 12 Local dashboard | Live view and history on the PC itself |
| 13 Container | The same app in one container |
| 14 Easy deployment | Setup commands, ready images, a guide for each cloud, complete documentation and a second audit |

---

## Phase 9 — Compare and simplify

Goal: remove what is not useful before it is audited, documented and ported.

- [ ] **9.1 Comparison with similar platforms.** Agreed criteria; the closest candidates tried, the others read
      about; result in `docs/COMPARISON.md`; useful gaps noted as ideas. **On hold: skip it, do it after 14.5.**
- [x] **9.2 Remove the playground:** page, route, service. The test that stops an answer half-way moves to the chat.
- [x] **9.3 Smaller dashboard:** without the charts for tokens by model, time to first token and GPU history, and
      without the "Time to first token" number of today.
- [x] **9.4 Stop saving GPU samples** in the hub, with `GET /api/node/metrics`. The table stays until 9.9.
- [x] **9.5 Delete applications** that have no active key, instead of archiving them.
- [x] **9.6 Logs API:** the audit log can be filtered by category (security, changes, PC).
- [x] **9.7 Logs page:** tabs Requests, Security, Changes and PC; requests grouped by day, "Failed only", details of
      a request with its error in plain words.
- [x] **9.8 Explain aliases** on the Models page with an example, and make the section less prominent.
- [x] **9.9 Remove the unused table and column** (`node_metrics`, `applications.archived_at`), in a deployment after
      the one with 9.2–9.8.

**Acceptance:** none of the removed parts is left in code, API or documents; an application without active keys can
be deleted and its past requests are still in the logs; a failed login and a failed request can each be found in
two clicks.

---

## Phase 10 — Audit and go public

Goal: strangers may read the code and use it, and nothing in it belongs to one person or installation.

- [x] **10.1 Threat model for a product:** SECURITY §1 for unknown users, a public repository and other people's PCs.
- [x] **10.2 Security audit of the current app:** by area, plus attacks on the running app. Every finding rated.
- [x] **10.3 Fix the findings,** each with a test, or accept it with a written reason.
- [x] **10.4 No installation's settings in the repository:** `database_id`, names, addresses.
- [x] **10.5 Documentation for strangers:** licence, README, how to report a security problem, how to contribute;
      nothing that assumes a certain PC.
- [x] **10.6 Private copies:** Deploy works only in a private repository; an Update button takes over new versions
      safely; nothing about a certain installation in any file; a guide. Tried once after 10.7.
- [x] **10.7 Publish:** a new repository with one commit, everything checked again, workflows safe for strangers' pull
      requests, repository settings, then public.

**Acceptance:** a stranger can read, run and deploy the project without asking; an installation gets a new
version with two buttons; the public repository holds no secret, no personal data and no deployment token.

---

## Phase 11 — Concurrency

Goal: known behaviour when things happen at once, and more than one request at a time for those whose card can do it.

- [x] **11.1 Tests for things that happen together:** request, cancel, pause, replaced connector, model operations,
      deleting a key.
- [x] **11.2 Parallel requests as a setting** that reaches the hub and Ollama from one place. Default 1.
- [x] **11.3 Fairness and quota:** one API key cannot fill the queue; how exact the quota is, is decided and written
      down.
- [x] **11.4 Measure** 1, 2 and 4 requests at a time, and write down what to expect.

**Acceptance:** with the setting at 2, two answers stream at the same time, and pause, cancel and disconnect still
behave as documented; one busy key does not stop another.

---

## Phase 12 — Local dashboard

Goal: a page on the PC that shows what happens right now, also without internet.

- [x] **12.1 History on the PC:** the connector stores numbers about requests and GPU readings, with an end date.
- [x] **12.2 Local server in the connector:** read-only, for this PC only, protected against other websites.
- [x] **12.3 The page:** live GPU, loaded models, running requests, connection and last errors; charts for tokens by
      model, time to first token and GPU history.
- [x] **12.4 Ship it:** port on `127.0.0.1` and a volume in the Compose file, documentation, security check.

**Acceptance:** the page updates every second without a request to Cloudflare; it works with the network cable
pulled; no prompt or answer is on it or in its files; another website cannot read it.

---

## Phase 13 — Container

Goal: the same app without Cloudflare, in one container.

- [x] **13.1 Spike:** a Node hub answers one real request through the unchanged connector, streaming and cancelling.
- [x] **13.2 Separate the platform from the app:** what differs sits behind interfaces. Cloudflare behaves as before.
- [x] **13.3 SQLite file as the database,** with the same tables, migrations and repositories.
- [x] **13.4 The hub on Node:** WebSocket, storage, timers, one event after the other.
- [x] **13.5 The server:** start, settings, web app files, visitor's address behind a proxy, daily cleanup, shutdown.
- [x] **13.6 Admin and backup commands** for the container.
- [x] **13.7 The same tests on both paths,** in CI.
- [x] **13.8 Image and Compose file** with automatic HTTPS, tested on a PC. The first real deployment is part of 14.4.
- [ ] **13.9 Security audit of the container path.**

**Acceptance:** the OpenAI SDK, the web app and the connector work against the container exactly as against
Cloudflare; restarting it loses nothing but running requests; the audit has no open finding of high severity.

---

## Phase 14 — Easy deployment

Goal: a stranger gets from nothing to the first answer with one short page.

- [ ] **14.1 Setup command for Cloudflare:** database, secrets, migrations, deployment and user in one guided run.
- [ ] **14.2 PC setup without building:** ready connector image; NVIDIA, AMD or no graphics card.
- [ ] **14.3 Releases:** version numbers, changelog, published images.
- [ ] **14.4 Guides** for AWS, Azure and GCP, each tried on a real account. **On hold until the maintainer has created the
      accounts:** skip it, the other tasks go on.
- [ ] **14.5 Updating** on both paths, with a backup first; hub and connector say so when their versions do not fit.
- **9.1 Comparison with similar platforms** (see phase 9) is done here.
- [ ] **14.6 Complete documentation,** covering every aspect of the project: using it, running it, its API, how it is
      built and why, security, development, and its history from version 1 on.
- [ ] **14.7 Trial by somebody who does not know the project,** with that documentation, and fix what stops them.
- [ ] **14.8 Security audit of version 2:** everything that was built or changed since 10.2, on both paths. Every finding
      fixed with a test, or accepted with a written reason.

**Acceptance:** somebody new gets an answer from their own PC through their own deployment with the guide alone, on
Cloudflare and on one VM; every part of the product is documented, and no page describes something that does not exist;
the audit has no open finding of high severity.

---

## Parked (do not start or propose; only when the maintainer brings it up)

- **Cloud model providers** (tasks 8.1–8.3 of version 1, ADR-010).
- Several users or several PCs in one installation · agents and tool calling · RAG and embeddings · vision models ·
  mobile app · moving data from a container back to Cloudflare.
