# 05 — Concurrency and parallelism

**Status:** accepted 2026-12-23, [phase 11](../ROADMAP.md) · **Added:** 2026-12-22 · **Effort:** small to medium

## The idea

Check how llm-hub behaves when several things happen at once, and let people with a stronger graphics card run
several requests in parallel.

## Why it is needed

- The limit of one request at a time was chosen for a 4 GB card (ADR-014). Other users have more.
- With several applications, one should not be able to block the others.
- Moving the hub away from Durable Objects removes protection against race conditions that exists today.

## Feasibility

Feasible, the base is good. Today one request runs and eight may wait. The load test (task 7.6) confirms the
queue. Reading the code found no race in how the hub accepts a request.

**Parallel requests are mostly prepared.** The hub's queue already takes a concurrency number, and the connector
can run several requests. The limit of 1 is fixed in two places that must match: `HUB_CONFIG.maxConcurrency` in
`apps/worker/src/hub/config.ts`, and `OLLAMA_NUM_PARALLEL` in `infra/node/docker-compose.yml`. More parallel
requests need more graphics memory, and each one gets slower.

**Known gaps**

| Gap | Effect |
|---|---|
| The monthly token quota is checked before a request and counted after it | Requests at the same time can go a little over the quota |
| The queue is first come, first served for all API keys together | One key can take all eight waiting places. Only its limit per minute slows it down |
| Queue and rate limits are in memory | They start again after a restart. Accepted in ADR-011 |

**For the container path:** the hub must do one thing after the other by itself wherever it now relies on the
Durable Object, for example when a pause and a new request arrive together.

## Expected development path

1. List everything that can happen at the same time (requests, cancel, pause, connector replaced, model
   operations, admin changes), and write tests for the combinations that have none.
2. Make the number of parallel requests a setting that reaches the hub and Ollama from one place.
3. Decide on fairness between keys, and whether the quota has to be exact.
4. Measure with 1, 2 and 4 parallel requests, and write down what a graphics card can do.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Set by hand, or suggested from the graphics memory?
- Is a small overrun of the quota acceptable? It is the simplest answer.
- Several models loaded at once: part of this idea, or later?
- Several PCs for one hub is out of scope today (CLAUDE.md). Does that stay for the product?
