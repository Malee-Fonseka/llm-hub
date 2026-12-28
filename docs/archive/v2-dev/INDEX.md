> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Documentation

**Current version: 2** (in progress, since 2026-12-23). Version 1 is finished and [archived](../v1/README.md).

| Version | What | State |
|---|---|---|
| 1 | An app for one user on Cloudflare, phases 0–7 | Finished 2026-12-21 |
| **2** | A product that others can deploy, phases 9–14 | In progress: phase 9 is built, 9.1 is on hold |

For people who want to use llm-hub: the [README](PROJECT_README.md) of the project. To change something:
[CONTRIBUTING](../../../CONTRIBUTING.md). To report a security problem: [here](../../../.github/SECURITY.md).

## Which document for what

| Question | Document |
|---|---|
| What is next? | [ROADMAP](ROADMAP.md) |
| How is a task done, and what is still undecided? | [BACKLOG](BACKLOG.md) |
| What was decided, and why? | [DECISIONS](../../explanation/decisions.md), starting with its status table |
| How does it work **today**? | [ARCHITECTURE](ARCHITECTURE.md), [API](API.md), [DATA_MODEL](DATA_MODEL.md), [CONNECTOR_PROTOCOL](CONNECTOR_PROTOCOL.md), [SECURITY](SECURITY.md), [LOCAL_NODE](LOCAL_NODE.md), [CONTAINER](CONTAINER.md) |
| Where do the plans come from? | [ideas](../../ideas/README.md): background, not tasks |

## When documents disagree

The higher one wins:

1. What the maintainer says.
2. [DECISIONS](../../explanation/decisions.md): the accepted or proposed ADR with the highest number.
3. [ROADMAP](ROADMAP.md) and [BACKLOG](BACKLOG.md).
4. The documents about how it works today.
5. [ideas](../../ideas/README.md).

[archive](../v1/README.md) never wins: it is history.

**A document about today is no reason to stop.** A roadmap task changes what it describes. Do the task, and update
that document in the same change. The same goes for comments in the code.

## Rules for these documents

- Numbers of tasks (`9.1`), decisions (`D14`) and ADRs are never used twice. Tasks 0.1–8.3 and D1–D13 are in the
  archive.
- Documents about today describe only what is built. Plans go into the roadmap and the backlog.
- Everybody can read this: no personal data, addresses, account ids or tokens, and nothing about a certain computer or
  installation (ADR-023). Use `<account>`.
- When a version is finished: copy the documents to `archive/<version>/` with the "archived" note on top of each,
  and start the next roadmap with the next phase number (ADR-021).

**Words.** The *maintainer* runs this project and approves changes. The *owner* in the documents about today is the
admin of one installation.
