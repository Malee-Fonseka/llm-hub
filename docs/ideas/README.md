# Ideas

Where version 2 comes from, and the place for new ideas. **These are not tasks:** they say why something is wanted and
what was found out. What is done, and how, is in the [roadmap](../ROADMAP.md) and the [backlog](../archive/v2-dev/BACKLOG.md), and those
win when they differ from an idea.

Ideas 01–08 were accepted on 2026-12-23. A new idea becomes work only when the maintainer decides so. Then it gets an
ADR in [DECISIONS.md](../explanation/decisions.md) if it changes a settled decision, a task, and a plan as usual.

## The goal behind them

Turn llm-hub from an app for one person into a **product that other people can deploy for themselves**.

## List

| # | Idea | Feasible? | Effort | Depends on | Roadmap |
|---|---|---|---|---|---|
| [01](01-compare-similar-platforms.md) | Compare with similar platforms | Yes | Small | — | 9.1 |
| [02](02-public-repo-and-own-deployment.md) | Public product repository, own deployment apart from it | Yes, but not as a GitHub fork | Small | 04 (first part) | 10.4–10.7 |
| [03](03-deploy-on-major-clouds.md) | Deploy on AWS, Azure and GCP with one container; Cloudflare as its own path | Yes | **Large** | — | 13, 14.4 |
| [04](04-security-audit.md) | Security audit | Yes | Medium | Second part: 03 | 10.1–10.3, 13.9 |
| [05](05-concurrency-and-parallelism.md) | Concurrency and parallelism | Yes, the base is good | Small to medium | — | 11 |
| [06](06-easy-deployment.md) | Easy deployment | Yes | Medium | 03 for the container path | 14 |
| [07](07-local-live-dashboard.md) | Local live dashboard | Yes | Medium | — (full version: 03) | 12 |
| [08](08-simplify-the-web-app.md) | Simplify the web app: dashboard, applications, aliases, logs, playground | Yes | Medium | — | 9.2–9.9 |

Effort is relative, not a time estimate.

## What was decided

ADR-016 to 023 in [DECISIONS.md](../explanation/decisions.md); open points in [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

## Adding an idea

Copy this into `NN-short-name.md` with the next free number, and add a row to the list above.

```markdown
# NN — Title

**Status:** idea · **Added:** YYYY-MM-DD · **Effort:** small / medium / large

## The idea
## Why it is needed
## Feasibility
## Expected development path
## Open questions
```

Status is one of: `idea`, `accepted` (moved to the roadmap, with a link), `dropped` (with the reason).

The feasibility notes come from reading the code, the Git history and public web pages on 2026-12-22 (01–07)
and from reading the code on 2026-12-23 (08). Nothing was built or deployed to
try them. Prices and free offers change: check them again before relying on them.
