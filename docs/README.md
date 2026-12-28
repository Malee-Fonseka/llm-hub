# Documentation

**For** everybody. **Answers:** which document do I need, and which one counts?

New here? Start with [your first answer](tutorial/getting-started.md). What exists and what does not: [status](ROADMAP.md#status-at-a-glance).

## Find your document

| I want to | Read | Status of the topic |
|---|---|---|
| **Learn** | | |
| see it work on my computer | [Getting started](tutorial/getting-started.md) | Built |
| **Get something done** | | |
| put it online for free | [Deploy on Cloudflare](guides/deploy-cloudflare.md) | Built |
| run it on my own machine | [Deploy as a container](guides/deploy-container.md) | Partial |
| connect my PC, choose a model, solve a problem | [Connect the PC](guides/connect-pc.md) | Built; Linux not tried |
| back up, restore, update, change secrets | [Operate](guides/operate.md) | Built |
| **Look something up** | | |
| endpoints and errors | [HTTP API](reference/api.md) | Built |
| settings and limits | [Configuration](reference/configuration.md) | Built |
| components and flows | [Architecture](reference/architecture.md) | Built; container partial |
| tables, retention, backups | [Data model](reference/data-model.md) | Built |
| messages between hub and PC | [Connector protocol](reference/connector-protocol.md) | Built |
| what is protected, and how | [Security](reference/security.md) | Built; container not audited |
| **Understand** | | |
| why it is built this way | [Design](explanation/design.md) | |
| what was decided, and when | [Decisions](explanation/decisions.md) (ADRs) | Living document |
| what was built, in which order, and what is next | [Roadmap](ROADMAP.md) | Living document |
| where plans came from | [Ideas](ideas/README.md) | Background, not tasks |

To change something, read [CONTRIBUTING](../CONTRIBUTING.md). To report a security problem, read [this](../.github/SECURITY.md).

## When documents disagree

The higher one wins:

1. What the maintainer says.
2. [Decisions](explanation/decisions.md): the accepted ADR with the highest number.
3. The [roadmap](ROADMAP.md).
4. Reference, guides, tutorial and design. They describe today.
5. [Ideas](ideas/README.md).

The [archive](#archive) never wins. If a document about today differs from the code, the code is what runs: correct the document.

## Rules for writing

- **One kind per document:** tutorial, guide, reference or explanation. One place for each fact, links from everywhere else.
- **The top says** for whom it is, which question it answers, and its status.
- **Status words:** *built* works, has tests and is documented. *Partial* says what is missing. *Planned* has no code yet.
- **Reference documents describe only what is built.** Plans are only in the roadmap.
- **Section numbers stay.** Comments in the code cite them.
- **Public:** no personal data, addresses, account ids or tokens, nothing about a certain computer or installation, and no open security finding.
  Use `<account>`.
- **Short sentences, present tense, plain words.**

A change in the code changes its document in the same commit. `pnpm test` checks links and commands.

**Words.** The *maintainer* runs this project. The *owner* is the admin of one installation.

## Names in code comments and older decisions

They use the names that documents had before 2026-12-28. The section numbers are the same, except for the last four rows.

| Name | Now |
|---|---|
| ARCHITECTURE, ARCH | [reference/architecture.md](reference/architecture.md) |
| API | [reference/api.md](reference/api.md) |
| DATA_MODEL, DATA, DM | [reference/data-model.md](reference/data-model.md) |
| CONNECTOR_PROTOCOL, PROTO | [reference/connector-protocol.md](reference/connector-protocol.md) |
| SECURITY, SEC | [reference/security.md](reference/security.md) |
| DECISIONS, ADR-nnn | [explanation/decisions.md](explanation/decisions.md) |
| LOCAL_NODE, NODE | [guides/connect-pc.md](guides/connect-pc.md), settings in [reference/configuration.md](reference/configuration.md) |
| CONTAINER | [guides/deploy-container.md](guides/deploy-container.md) |
| Tasks 0.1–8.3, D1–D13 | [archive/v1](archive/v1/BACKLOG.md) |
| Tasks from 9.1, BACKLOG, D14–D35 | [Roadmap](ROADMAP.md), details in [archive/v2-dev](archive/v2-dev/BACKLOG.md) |

## Archive

History, never rules. Files there turn up in searches: check the path.

| Folder | Holds |
|---|---|
| [archive/v1](archive/v1/README.md) | Version 1, finished on 2026-12-21 |
| [archive/v2-dev](archive/v2-dev/README.md) | Version 2 as documented until 2026-12-28, before the rewrite |
