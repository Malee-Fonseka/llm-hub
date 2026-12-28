# 08 — Simplify the web app

**Status:** accepted 2026-12-23, [tasks 9.2–9.9](../ROADMAP.md) · **Added:** 2026-12-23 · **Effort:** medium

## The idea

Remove or rework the parts of the web app that are of little use:

| # | Part | Wish | Suggestion |
|---|---|---|---|
| 1 | Dashboard: tokens by model, time to first token, GPU history | Remove; show them in the [local dashboard](07-local-live-dashboard.md) | Agree |
| 2 | Applications | Allow deleting one that has no active keys | Agree, and let it replace archiving |
| 3 | Aliases | What are they for? | Keep, explain better, make less prominent |
| 4 | Logs | Categories, easier to read | Agree; the audit log needs it most |
| 5 | Playground | Remove | Agree |

## Why it is needed

- Every page has to earn its place, more so in a product that strangers use.
- What is removed does not have to be checked in the [security audit](04-security-audit.md), documented or
  kept working on two deployment paths. So this idea is best done **before** 02, 03 and 04.

## Feasibility

All five are feasible.

### 1. Dashboard

The cloud dashboard should answer: is the PC online, is it used, is something failing? The PC card, today's
numbers and "Requests per day" do that.

- Time to first token is also one of today's numbers. Suggestion: remove it there too. Each request keeps it in
  the logs.
- Without the GPU history, the hub no longer has to save a sample every 5 minutes (`node_metrics`). That means
  fewer database writes and less code in the hub.
- The usage data by model stays in the API: the model filter of the logs uses it.
- The local dashboard then needs a small history of its own, which makes idea 07 bigger. These charts can be
  removed before it exists.

### 2. Deleting applications

Today an application can only be archived. That cannot be undone, and its name stays taken. Suggestion:

- Deleting is possible when no key is active (all revoked or expired, or none). Otherwise the app asks to
  revoke them first.
- It deletes the application, its keys and their monthly totals. Log rows stay until their normal end after 90
  days, shown as "Deleted application".
- Archiving goes away, because it would do nearly the same. Applications that are archived today can be deleted.

To watch: a request can still be running when its key is deleted. Its log row and its usage are written
together, so the missing key must not make both fail. DATA_MODEL says that applications and keys are never
deleted; that rule changes.

### 3. Aliases

An alias is a second name for a model. Programs ask for `chat-default`, and the owner decides which model that is.

- The model can be changed without changing any program.
- A program that only accepts OpenAI's model names can use an alias such as `gpt-4o-mini`.

Whoever only uses the chat does not need them. For a product with an API they are useful and cost little to keep.
The Models page does not explain them well: it needs an example, and the section can be less prominent.

### 4. Logs

The audit log shows 28 kinds of events in one list, without a filter and with technical details such as
connection ids. The request log has five filters and eight columns. Suggestion, four tabs:

| Tab | Shows |
|---|---|
| Requests | Questions to the models |
| Security | Logins, wrong codes, password changes |
| Changes | Applications, keys, models, aliases |
| PC | Connected, disconnected, paused, resumed |

- Requests: grouped by day, a "Failed only" button, fewer columns. A click on a row opens all details, with the
  error in plain words.
- The events already have a prefix (`auth.`, `app.`, `key.`, `model.`, `alias.`, `node.`), so the categories need
  no new data. The API needs a filter for them, and possibly the database an index.

### 5. Playground

The chat can already choose a model and its settings. Only the comparison of two models side by side is lost.

- The settings form is shared with the presets of the chat and stays.
- The test that stops an answer half-way (`apps/worker/contract/chat-stop.test.ts`) uses the playground. It has
  to move to the chat: cancelling must always be tested (CLAUDE.md).
- Old log rows with the source "playground" exist for up to 90 days and must still be shown.
- The README has a screenshot of it.

## Expected development path

1. Remove the charts and the playground: only less code, so the rest gets easier.
2. Delete applications instead of archiving them.
3. Rework the logs.
4. Explain aliases on the Models page, together with any of the above.
5. Stop saving GPU samples. Removing the table itself comes in a later deployment (ARCHITECTURE §8).

Update API.md, DATA_MODEL.md, the README and its screenshots along the way.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Keep aliases as suggested, or remove them after all?
- May archiving go away completely?
- Should a single revoked key be deletable too, without deleting its application?
- Is the time to first token also removed from today's numbers?
- Is the GPU history of the last 30 days worth keeping somewhere before it is deleted?
