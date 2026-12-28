> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Backlog — version 2

The "how" for every task in [ROADMAP.md](ROADMAP.md), in the same order. Start each task's plan here. Nothing here
replaces the plan-and-approve step, and a plan may choose a better way: say so in the plan.

Written on 2026-12-23 from reading the code; nothing was tried. File names can have changed by the time a task
starts: check first.

Version 1 (tasks 0.1–8.3, decisions D1–D13) is in the [archive](../v1/BACKLOG.md).

Short names: `ADR-nnn` = DECISIONS.md, `ARCH §n` = ARCHITECTURE.md, `PROTO §n` = CONNECTOR_PROTOCOL.md, `SEC §n` =
SECURITY.md, `DM` = DATA_MODEL.md, `API` = API.md, `NODE §n` = LOCAL_NODE.md.

---

## 1. Order at a glance

| # | Task | Needs | Decisions |
|---|---|---|---|
| 9.1 | Comparison with similar platforms: **on hold until after 14.5** | — | D16 |
| 9.2 | Remove the playground | — | |
| 9.3 | Smaller dashboard | — | D17 |
| 9.4 | Stop saving GPU samples | 9.3 | |
| 9.5 | Delete applications | — | D15, D18 |
| 9.6 | Logs API | 9.5 | |
| 9.7 | Logs page | 9.6 | |
| 9.8 | Explain aliases | — | |
| 9.9 | Remove unused table and column | 9.2–9.8 **live** | D19 |
| 10.1 | Threat model for a product | 9.2–9.9 | D14 |
| 10.2 | Security audit | 10.1 | D20 |
| 10.3 | Fix the findings | 10.2 | |
| 10.4 | No installation's settings in the repository | — | |
| 10.5 | Documentation for strangers | 10.4 | D21, D22 |
| 10.6 | Private copies: Deploy, Update, guide | 10.4; the trial needs 10.7 | |
| 10.7 | Publish | 10.3, 10.5, 10.6 except its trial | D23 |
| 11.1 | Tests for things that happen together | 9.5 | |
| 11.2 | Parallel requests as a setting | 11.1 | |
| 11.3 | Fairness and quota | 11.1 | D24, D25 |
| 11.4 | Measure | 11.2 | |
| 12.1 | History on the PC | 9.4 | |
| 12.2 | Local server in the connector | — | D26 |
| 12.3 | The page | 12.1, 12.2 | |
| 12.4 | Ship it | 12.3 | D27 |
| 13.1 | Spike: hub on Node | — | |
| 13.2 | Separate platform and app | 13.1 | |
| 13.3 | SQLite file | 13.2 | |
| 13.4 | Hub on Node | 13.2, 13.3, 11.1 | |
| 13.5 | Server | 13.3, 13.4 | |
| 13.6 | Admin and backup commands | 13.3 | D28 |
| 13.7 | Same tests on both paths | 13.5 | |
| 13.8 | Image and Compose file | 13.5, 13.6 | D29 |
| 13.9 | Audit of the container path | 13.8 | |
| 14.1 | Setup command for Cloudflare | 10.4 | |
| 14.2 | PC setup without building | 12.4 | D31 |
| 14.3 | Releases | 10.7, 13.8, 14.2 | D32 |
| 14.4 | Cloud guides, first real deployment: **on hold until the accounts exist** | 13.9, 14.3 | **D30**, D33 |
| 14.5 | Updating | 14.3 | |
| 14.6 | Complete documentation | 14.1–14.5, 9.1 | D34 |
| 14.7 | Trial by somebody new | 14.6 | |
| 14.8 | Security audit of version 2 | all | |

Phases 11 and 12 and task 14.1 do not depend on each other and may change places. 9.1 stops nothing and is on hold: the
finished version 2 is compared.

---

## 2. Decisions

**A task is not blocked by an open decision that has a default:** use the default and name it in the task's plan. Only
the ones marked **owner must choose** have to be answered, and only before the task they belong to.

| # | Before | Question | Default |
|---|---|---|---|
| D14 | 10.1 | One user per installation? | Yes (ADR-016) |
| D15 | 9.5 | Does archiving go away once deleting exists? | Yes (ADR-019) |
| D16 | 9.1 | Is the comparison public? | Yes, in `docs/`, with a date and only what was checked |
| D17 | 9.3 | Is "Time to first token" also removed from today's numbers? | Yes; it stays in each request's log |
| D18 | 9.5 | Can one revoked key be deleted without its application? | Not in 9.5; only together with the application |
| D19 | 9.9 | Keep the GPU history of the last 30 days? | No. Old rows are deleted after 30 days, so only a backup made before 9.4 went live has all of it |
| D20 | 10.2 | Is the result of the audit public? | Fixed findings yes. **Open ones never go into a file of this repository**: tell the maintainer in the chat |
| D21 | 10.5 | Which licence? | **MIT** (ADR-022) |
| D22 | 10.5 | Final name? | `llm-hub` (ADR-022) |
| D23 | 10.7 | Publish the history of the private repository, or start with one commit? | **One commit in a new repository** (ADR-023) |
| D24 | 11.3 | May parallel requests go a little over the monthly quota? | Yes, documented |
| D25 | 11.3 | How are waiting places shared between keys? | One key may hold at most half of them |
| D26 | 12.2 | Does the local page need a login? | No: only from this PC, read-only, no private text |
| D27 | 12.4 | Is the local page on by default? | Yes, on `127.0.0.1` only, with a setting to turn it off |
| D28 | 13.6 | Can data move from Cloudflare to a container? | One way, from the file of `pnpm db:backup`: built with 13.6 |
| D29 | 13.8 | Which processors? | x86 and ARM: ARM machines are often cheaper |
| D30 | 14.4 | Which cloud first, and who pays for the trials? | **Owner must choose** before anything is created; put off on 2026-12-28. Suggested: GCP, because one small VM can stay free |
| D31 | 14.2 | macOS for the PC side? | Not supported: Docker on a Mac cannot use its graphics chip |
| D32 | 14.3 | Where are images published? | GitHub's container registry |
| D33 | 14.4 | Oracle Cloud? | Not promised. One sentence: the container should run there, untested |
| D34 | 14.6 | Where can the complete documentation be read? | As Markdown in `docs/`, readable on GitHub. A website made from it can come later |
| D35 | 10.7 | Does Dependabot open pull requests for new versions? | No: its settings file would do the same in every private copy. Images, actions and packages are updated by hand for each release (14.3) |

**Actions only the maintainer can do:**

| Before | Action |
|---|---|
| 9.9 | Deploy 9.2–9.8, then make a backup (`pnpm db:backup --remote`) |
| 10.7 | Create the new repository, push the first commit, switch it to public, turn on GitHub's security features |
| 14.4 | Accounts, VMs and domain names on the clouds, with a spending limit |
| 14.3 | Allow the workflow to publish images |
| 14.7 | Find somebody to try it |
| Always | Review and commit |

---

## 3. Conventions used by every task

- **Layers** (ADR-012, ARCH §6): `routes → services → repositories/adapters`. Services import neither Hono nor
  `cloudflare:*`.
- **Both paths** (ADR-017): new code outside the adapters must run on Cloudflare **and** in Node. No new use of a
  Cloudflare-only feature outside `hub/NodeHub.ts`, `adapters/`, `db/client.ts`, `index.ts` and the env check.
- **Errors, validation, ids, time, logs, CPU, Durable Object rules:** as in CLAUDE.md.
- **Private text in tests** is written as `…-TEXT`, so that the log guard finds it.
- **Removing things:** a migration may only add. What the version before still uses is removed one deployment later
  (ARCH §8). Say which documents, tests, README parts and pictures mention the removed thing, and clean them too.
- **Old names in stored data** outlive the code: log rows for 90 days, audit rows for 365. Reading them must work.
- **Nothing personal in files** (ADR-018).
- **Done:** checks green, documents about today updated, task ticked. Then stop: the maintainer reviews and commits.

---

## Phase 9 — Compare and simplify

Background: ideas [01](../../ideas/01-compare-similar-platforms.md) and [08](../../ideas/08-simplify-the-web-app.md).

### 9.1 Comparison with similar platforms
- **On hold until after 14.5.** Skip it; phase 9 is complete without it.
- **Approach:** criteria: cost with any server it needs, setup steps, open ports, API compatibility, keys and limits,
  usage data, model management, chat, who can see prompts, licence, how alive the project is. Candidates: see
  [idea 01](../../ideas/01-compare-similar-platforms.md); search again first. Use official documentation, with a link and a
  date for each statement. Try the closest ones only after asking: they run on a PC that is used for other work.
- **Result:** `docs/COMPARISON.md`: one table, who should use what, and what llm-hub lacks. Gaps become ideas, not
  tasks.
- **Tests:** none.

### 9.2 Remove the playground
- **Approach:** delete `routes/playground.tsx`, `hooks/use-playground.ts`, `lib/playground.ts` and the menu entry in the
  web app; `routes/api/playground.ts`, `services/playground.ts` and their wiring in the Worker.
- **Stays:** `components/answer-settings.tsx` and `lib/preset-form.ts` (used by presets), and `services/answer.ts`. Its
  `source` then has one value left: simplify it.
- **Stays readable:** `playground` as a source of old log rows (database enum, `/api/usage`, label in the web app). The
  protocol's `requestSource` can lose it only if nothing old still sends it.
- **Tests:** move `contract/chat-stop.test.ts` to `/api/conversations/:id/messages` **before** deleting the route:
  cancelling must always be tested. Remove `playground-page.test.tsx`; adapt the accessibility, page and preset tests.
- **Docs:** API "Chat, presets, playground", ARCH §1 and §5, README (features, picture).

### 9.3 Smaller dashboard
- **Approach:** in `routes/dashboard/` remove `gpu-history.tsx` and the two charts in `usage-charts.tsx`; in
  `lib/dashboard.ts` the tile and the helpers that nothing uses any more. Keep the period choice and "Requests per day".
- **Stays:** `groupBy=model` of `/api/usage/summary`, because the model filter of the logs uses it.
- **Check:** whether `avgTtftMs` and `coldStarts` still have a reader. The speed tile leaves out cold starts, too. Remove
  only what nothing reads.
- **Tests:** `dashboard*.test.*`. **Docs:** API, README picture.

### 9.4 Stop saving GPU samples
- **Approach:** remove `hub/metrics-sample.ts`, its use in `NodeHub.ts`, the deadline `metricsSample`, the storage key
  `sample`, `repositories/node-metrics.ts` and `GET /api/node/metrics`. The latest values (`GET /api/node`) stay.
- **Watch out:** the live hub has a stored deadline and maybe a sample from the version before. The new code must drop
  both without an error, and the alarm must not repeat for ever because of an unknown deadline. Test it.
- **Stays until 9.9:** the table, and its line in the cleanup, so that old rows still disappear.
- **Docs:** ARCH §3, DM, API.

### 9.5 Delete applications
- **Approach:** `DELETE /api/apps/:appId` → 204; 409 `conflict` while a key is active; 404. In one `db.batch`: monthly
  totals of its keys, keys, application, each with the condition "no active key" in the SQL, so that a key created in
  the same moment is not lost.
- **Archiving goes away** (D15): route, service, texts, "Show archived". No code reads `archived_at` any more, so
  archived applications become normal ones without active keys and can be deleted. This includes the check in
  `repositories/api-keys.ts`: otherwise a new key for such an application would be refused.
- **A running request whose key is deleted:** `UsageRepository.ended` writes the log row and the monthly total in one
  batch, and the total has a foreign key. Write the total with `INSERT … SELECT … FROM api_keys WHERE id = ?`, as the
  chat answer does it already, so that it adds nothing when the key is gone.
- **Logs:** an unknown `appId` is shown as "Deleted application". The audit event `app.delete` keeps the name in
  `details`, so that the audit log can name it. Old `app.archive` events keep their label.
- **Tests:** active, expired and revoked keys; no keys; two at the same time; the running request; the name is free
  again; logs before and after.
- **Docs:** API, DM (the rule "never deleted"), SEC §5 and §14, comments in `db/schema.ts` and `repositories/apps.ts`.

### 9.6 Logs API
- **Approach:** `GET /api/audit?category=security|changes|pc`. The category follows from the prefix of the action:
  `auth.` → security; `app.`, `key.`, `model.`, `alias.` → changes; `node.` → pc. One table in one place, with a test
  that every action the code writes has a category. An unknown action appears only without a filter.
- **Check:** the number of rows read, with `EXPLAIN QUERY PLAN` as for the request log. Add an index only if it is
  needed: each one costs a write for every event.
- **Docs:** API, DM.

### 9.7 Logs page
- **Approach:** tabs with addresses of their own: `/logs`, `/logs/security`, `/logs/changes`, `/logs/pc`; `/logs/audit`
  leads to one of them. Requests: rows grouped by day; columns time, from, model, status, tokens, total time; a button
  "Failed only" beside the filters; a row opens a dialog with everything else. Errors get a sentence from one table by
  error code, with the code next to it. Audit: no raw connection ids in the list; details on demand.
- **Tests:** `logs*.test.*`, keyboard and focus rules (ARCH §1), long lists with "Load more" across a day.
- **Docs:** ARCH §1 routes.

### 9.8 Explain aliases
- **Approach:** text and place only, in `routes/models/aliases.tsx`: what it is, one example (`chat-default` → today's
  model, changed later without touching a program), and the hint that an alias may have the name of an OpenAI model
  such as `gpt-4o-mini`. Folded when there is none.
- **Check:** that such a name really works from the OpenAI SDK (contract test).

### 9.9 Remove unused table and column
- **Needs:** 9.2–9.8 are live, and a backup exists.
- **Approach:** migration that drops `node_metrics` and `applications.archived_at`; remove both from `schema.ts`, the
  cleanup and test helpers. Read the generated SQL: dropping a column can rebuild a table that others refer to.
- **Tests:** migrate a database that has rows in all tables, and compare. Restoring an older backup and then migrating
  works (DM "Backups").
- **Also:** remove the deadline `metricsSample` and the storage key `sample` from the hub, once the version with 9.4
  has been live.
- **Note:** the first deployment that applies a migration through the workflow (ARCH §8). Going back to the version
  before mostly works: it cannot create applications, because Drizzle still names `archived_at`, and its nightly
  cleanup still looks for `node_metrics`. The way out is in ARCH §8. One deployment was chosen all the same.

---

## Phase 10 — Audit and go public

Background: ideas [02](../../ideas/02-public-repo-and-own-deployment.md) and [04](../../ideas/04-security-audit.md).

### 10.1 Threat model for a product
- **Approach:** rewrite SEC §1. New: a user who does not know the system, forgotten updates, readers of the code who
  look for weaknesses, a stranger's pull request, a manipulated dependency or image, and what a taken-over cloud side
  could do to the PC (only the fixed frames, model downloads, GPU time).
- **Result:** a list of questions for 10.2.

### 10.2 Security audit
- **Approach:** by area: login and sessions; API keys; node token and frames in both directions; model names and
  downloads; model output in the browser; limits and use of memory; logs; workflows and pinned actions; dependencies;
  Docker; Git history. Then against the running local app: wrong origins, forged and oversized frames, slow and
  parallel requests, lockout. Never against a real installation without asking.
- **Questions,** from the threat model (SEC §1). Each claim there is tried out, not only read:

  | Area | Questions |
  |---|---|
  | Login and sessions | Can a step be skipped or repeated? Can a stranger lock the owner out for long? What survives a password change? |
  | API keys | Does a key reach anything outside `/v1` or its allowed models? Do limits hold with many requests at once? |
  | Node token and frames | What does a false PC receive? What does the hub do with forged, oversized, late or endless frames? |
  | Commands for the PC | What is the worst that each command can do, with the worst values that the schema allows? |
  | Model names and downloads | Where may a download come from, and what limits its size? |
  | Model output | Can an answer, a title or a model name do anything but show text? Can a link or picture send data out? |
  | Limits | What costs the most work for the cheapest request, before and after the login? |
  | Logs and errors | Does an error message, a log or the audit log hold something private? |
  | Workflows | What can a pull request from a fork run, read or change? Who can start a deployment? |
  | Dependencies and images | Is each one what it says it is, still needed, and fixed to exact contents? |
  | Docker | Does each container have only the rights and the network it needs? |
  | Setup and updates | Which mistakes can a new owner make without noticing? How does an owner hear of a security fix? |
  | Git history | Secrets, personal data, addresses |
- **Severity:**
  - *Critical:* a stranger gets in, or runs code on the PC or in the cloud.
  - *High:* the same with one more condition, or private content is readable without a login.
  - *Medium:* a leaked key, token or session can do more than SEC §1.3 says; or a stranger can stop the service cheaply.
  - *Low:* a missing second line of defence, or a text that promises too much.
- **Findings:** severity, how to trigger it, suggested fix. Where they may be written: D20.
- **Honesty:** this is an internal audit. The documentation must not call it a penetration test.

### 10.3 Fix the findings
- **Approach:** one change per finding, highest severity first, each with a test that failed before. Accepted ones with
  the reason in SEC §13. Update SEC §14.

### 10.4 No installation's settings in the repository
- **Done (2026-12-24):** option (a) of three: no `database_id`, wrangler finds the database by its name (ARCH §8). A test
  looks for ids, addresses of sites and e-mail addresses in all files. The Worker name stays `llm-hub`: every Cloudflare
  account has its own address.

### 10.5 Documentation for strangers
- **As built (2026-12-24):** `LICENSE` (MIT, ADR-022), README in the order what it is, who it is for, what it costs,
  setup, API and updating, `CONTRIBUTING.md`, `.github/SECURITY.md` for private reports, and a PC guide for any reader.
  `worker/contract/docs.test.ts` checks the links between the documents, the `pnpm` commands in the guides, and the
  licence.
- **Pictures:** today's app with made-up data (1100 px wide, scale 1.5, headless Edge). Take new ones when a page looks
  clearly different.
- **Followed in a fresh copy:** the local setup up to the first login, the connector without Docker, and the PC part with
  Docker on Windows: both containers start, the connector reaches a local hub, and Ollama and the connector see the
  graphics card. The model folder was empty: no model was downloaded there and no question asked.
- **Not tried:** the PC part on Linux.
- **Not tried from start to finish:** the cloud steps: task 14.1.

### 10.6 Private copies
- **As built (2026-12-24):** ADR-023; guide in ARCH §8.
  - `deploy.yml` refuses to run in a public repository, and its job with the token uses no cache.
  - `update.yml`, in three jobs: *merge* fetches the public `main` and pushes the result to the branch `update`; *quality* is
    `ci.yml` on that commit (new input `ref`), without write access; *finish* moves `main` through GitHub's API, without
    `force`. It stops at a conflict, at changed workflow files and at a repository without a common history.
  - The address of the public repository is written in `update.yml`, not in a setting: a wrong value there would run
    somebody else's code.
  - `worker/contract/workflows.test.ts` runs the scripts out of the workflow files with real Git repositories.
  - Documents, archive, comments and test data say nothing about a certain person, PC, place or installation.
- **Seen on GitHub (2026-12-26):** Update takes over a normal change, and GitHub's own token can move `main` through the API.
  It stops when the new version changes a workflow file, and the merge by hand from its summary works.
- **Note:** GitHub's required reviewers need a public repository on the Free plan, so private copies keep the button.

### 10.7 Publish
- **As built (2026-12-26):** public, checked without login: the files, the author of each commit, CI, the rules for `main`,
  private vulnerability reporting.
- **For later commits:** a merge on GitHub's website uses the name of the GitHub profile, not the one from the Git settings.
- **Approach:** a new, still private repository. One commit with the files of `main`, made in a new folder, so that no old
  commit, branch or tag comes along. Its author uses GitHub's no-reply address, also for later commits.
- **Checklist:** search all files once more for secrets, personal data and addresses, also with a private list of words that
  is not in the repository; the pictures show made-up data; CI for pull requests from forks runs without secrets and with
  read rights only, and needs approval for all external contributors; `deploy.yml` and `update.yml` refuse to
  run there; secret scanning, push protection, Dependabot alerts and code scanning are on; private vulnerability reporting is on
  (`.github/SECURITY.md` sends people there); `main` is protected.
- **No `dependabot.yml` (D35):** Dependabot reports weaknesses, but opens no pull requests.
- **Order:** everything checked → the maintainer switches it to public → check once as a stranger, without login → the trial of
  10.6.
- **Cannot be undone:** what was public once may have been copied.

---

## Phase 11 — Concurrency

Background: idea [05](../../ideas/05-concurrency-and-parallelism.md).

### 11.1 Tests for things that happen together
- **As built (2026-12-26):** the list of pairs is the table in ARCH §3; no schema or protocol change.
  - `worker/test/together.test.ts` uses only the hub's HTTP interface and its socket, and says what holds in every order, so
    13.7 can run it against the Node hub. Only the reset between two tests knows the Durable Object.
  - `connector/test/together.test.ts`: delete, unload, cancel and a lost connection while the model answers.
  - Fixed on the way: a new password hash replaces only the one that was checked; a full session only takes the place of a
    living one; no waiting request starts on a connection that is ending; an edit does not delete a message that came later.
- **For 11.2:** `InferenceManager` and the connector are tested with two requests at once; the hub as a whole still runs 1.
- **For 13.4:** `OpTracker.start` reads its storage before it writes. The Durable Object lets nothing in between; on Node the
  same download would start twice. The same goes for the pause flag that is read before `admit`.

### 11.2 Parallel requests as a setting
- **As built (2026-12-26):** `PARALLEL_REQUESTS` in `infra/node/.env`, 1 to 8, default 1. Compose gives it to Ollama and to
  the connector, `hello` takes it to the hub, `hello.ack` and `/api/node` say what the hub uses. NODE §5, PROTO §5.
  - The hub starts requests together only for the same model and context length (ARCH §3), from Ollama's source (0.40.22,
    `server/sched.go`): any other one makes Ollama wait for all running answers and load again.
  - Queue length and time limits are unchanged. Measured on a graphics card in 11.4.

### 11.3 Fairness and quota
- **As built (2026-12-27):** ARCH §3 "Several API keys" and "Quota". No schema change.
  - **Fairness (D25):** a key can take 4 of the 8 waiting places, then 429 `key_queue_full`: 429 and not 503, because it is the
    key that sends too much, not the PC that is busy. The keys also take turns (`hub/queue.ts`): with places alone, a key with
    long answers would still make another one wait longer than the 60 s of the queue.
  - **Quota (D24):** unchanged. How far it can be exceeded is written down and tested.
- **Not built:** a place kept free for chats. Two busy keys can fill all 8 places, and then a chat gets `queue_full`.

### 11.4 Measure
- **As built (2026-12-27):** `pnpm load:test … --parallel <n>` checks the limits for `n` at once and prints the speed. The
  results are in NODE §5, what they mean for the limits in ARCH §3.
- **Result:** with 4 GB and `qwen3:1.7b`, 2 at once work with a context length of 4096, 4 only with 2048. The default stays 1,
  and so do the queue length and the time limits.
- **Not tried:** a full queue on a real card, larger models, and cards with more memory.

---

## Phase 12 — Local dashboard

Background: idea [07](../../ideas/07-local-live-dashboard.md), version A. ADR-020.

### 12.1 History on the PC
- **As built (2026-12-27):** DATA_MODEL "History on the PC". `node:sqlite`, so no new dependency; two tables.
  - **Where from:** `InferenceRunner` reports each end, `GpuProbe` each reading. While no report to the hub read the card, the
    recorder reads it every 30 s itself, so the history goes on without internet.
  - **The volume is here already,** not in 12.4: the container's file system is read-only. Its folder is in the image with
    the owner `node`, or a new volume would belong to root.
  - `temp_store = MEMORY`: SQLite has to keep temporary data somewhere, and `/tmp` is not the same in every setup.
- **For 12.2 and 12.3:** nothing reads the file yet; add the queries to `HistoryStore`. They block the connector while they
  run: adding up 100,000 rows took about 35 ms.

### 12.2 Local server in the connector
- **As built (2026-12-27):** API §5, SEC §12; `apps/connector/src/local/`. Off without `LOCAL_PORT`.
  - **Checked in a browser:** a page on another port could read nothing with `fetch`, `no-cors`, `POST`, `EventSource`, a
    script or a frame, and a foreign name for the PC got 403.
  - **Charts are added up in the connector's own thread:** with 200,000 requests, 30 days took about 0.4 s, 7 days under 0.1 s.
    So a result is kept for a minute. If that is ever too slow, move it to a worker thread.

### 12.3 The page
- **As built (2026-12-27):** `apps/connector/page/`, plain TypeScript without a framework, about 20 KB. `build:page` puts it into
  `dist/page`, next to the bundle and not inside it, so that it also works with `tsx`. Not shown: whether llm-hub is paused.
  - **Watches only while its tab can be seen,** so a forgotten tab does not keep the card busy. Without an update for 5 s it
    connects again: a browser does not try again after a refusal.
  - **Colours are a copy** of those in the web app; `page.test.ts` checks their contrast. Change both.
- **Later, not now:** a pause button. The pause belongs to the hub, so it needs a protocol change.

### 12.4 Ship it
- **As built (2026-12-27):** `http://localhost:8790`, on by default (D27), `LOCAL_PAGE=0` turns it off. NODE §2, SEC §12.
  - **A service of its own has the port,** not the connector: Docker does not start a container whose port is taken, so a page
    would have taken the PC offline. It is the image of the debug port and needs about 3 MB of memory.
  - **Checked with the real images** and without a connection to the cloud: on, off, port taken and free again, a new
    connector while the page is open, a foreign name, another website, and the address of the PC in the network.
- **Still to check by hand** on an installation: a question while the page is open; network cable pulled; another device in
  the same network.

---

## Phase 13 — Container

Background: idea [03](../../ideas/03-deploy-on-major-clouds.md). ADR-017.

### 13.1 Spike: hub on Node
- **Goal:** find out early whether this works. Throwaway code on a local branch or in the scratch folder.
- **Prove:** the unchanged connector connects to a Node WebSocket server; one answer from the real Ollama streams through
  the existing encoders; closing the client stops the GPU within a second; `ReadableStream` holds back when the client
  is slow; memory use at rest and with one long answer.
- **Result:** what the interface between hub and platform needs, written into ARCH §9, and an ADR if the design changes.
- **As found (2026-12-28):** it works, and the design stays: ARCH §9 has the interface, the measurements and three differences
  to handle. No ADR. What it changes for 13.2 to 13.7 is written there, marked "13.1".

### 13.2 Separate the platform from the app
- **Today only these know Cloudflare:** `hub/NodeHub.ts`, `hub/ops.ts` (a type), `adapters/hub.ts`, `adapters/hub-client.ts`,
  `db/client.ts`, `env.ts`, `index.ts`, `scheduled.ts`, `waitUntil` in routes and `middleware/apikey-auth.ts`, and the header
  `cf-connecting-ip` in `routes/api/http.ts` and `NodeHub.ts`.
- **Approach:** move the logic of `NodeHub.ts` into a class that gets socket, storage, alarm and background work passed in.
  `NodeHub` stays as a thin Durable Object around it. The visitor's address and "was it HTTPS" become functions of the
  platform.
- **Where the code goes:** suggested `apps/server` with only the Node adapters and the start, using the shared code of
  `apps/worker`. Moving that code to a package of its own is cleaner and a much bigger change: decide in the plan.
- **Rule:** no change in behaviour. All existing tests pass unchanged; CPU time of a stream on Cloudflare stays as it is
  (ADR-015).
- **As built (2026-12-28):** ARCH §6 has the list of Cloudflare's own files and what each shared part gets from its platform.
  - The shared code stays in `apps/worker`. A package of its own would move about 80 files and the paths in nearly every test,
    with no use for anybody. **`apps/server` starts with 13.3** and imports the shared code from there.
  - No test was changed. New: `contract/plain-node.test.ts` (a small platform in memory: a start for 13.4) and `test/visit.test.ts`.
  - For 13.4: `openConnector` has to return a `Response`, and Node cannot make one with status 101. The app has then checked the
    token, and the server can upgrade the socket.
  - For 13.5: `visit` gets only the `Request`. The address of the proxy's connection has to come in with it.

### 13.3 SQLite file as the database
- **Approach (13.1):** Node's own `node:sqlite`, as in the connector, behind the few methods of D1 that Drizzle's D1 driver
  calls (`prepare`, `bind`, `run`, `all`, `raw`, `batch` as a transaction): about 30 lines, no new dependency, and `Db`, `batch()` and
  `meta.changes` stay as they are. All migrations ran, also over existing rows, and so did chats, keys, logs, reports and
  the cleanup. The first idea, Drizzle's libSQL driver with the new dependency `@libsql/client`, is the way back if a
  repository test fails.
- Apply the same `.sql` files from `migrations/` at the start, in order, once, each in a transaction.
- **Differences to handle:** foreign keys and WAL mode have to be turned on; the type of errors when the disk is full; every
  query holds up the process while it runs, so measure the slowest report with many rows.
- **Tests:** the repository tests on both databases.
- **As built (2026-12-28):** ADR-024 and DATA_MODEL "The SQLite file of the container". Speed, a real full disk, 6 programs at once
  and a killed server were tried in a Linux container.
  - `apps/server/vitest.shared.config.ts` runs the Worker's own test files a second time, in Node on SQLite, 446 tests. New files take
    part by themselves. It lists the files that need the hub: **13.4 has to empty that list.**
  - For 13.4: a write has happened when the call returns, before its promise is awaited. The hub's storage can use the same file.
  - For 13.5: `openDatabase` needs the folder with the migrations, so the image has to contain it.

### 13.4 The hub on Node
- **Approach:** `ws` as the server (the connector uses it already). Storage as a small table in the same file. Normal
  timers instead of the alarm, set again after a restart. Presence as today: the last ping counts.
- **One after the other:** a Durable Object lets no other event in while it waits for its storage; Node does. Run everything
  that reads and then changes hub state through one queue, or keep that state in memory and write it behind. Tests of
  11.1 have to pass here.
- **13.1:** two ways worked in 20 of 20 trials: storage that answers at once (`node:sqlite` does) together with
  `allowSynchronousEvents: false` of `ws`, or one queue for all socket events. Suggested: the first, because a slow handler
  then holds up nobody. New test: `hello` and `node.inventory` in one packet.
- **Slow clients (13.1):** cut off a client when too much of its answer is waiting, and limit the sum of all. Catch and log
  the errors of every event handler.
- **Also:** the size limit of a frame, closing with 1001 at shutdown.
- **As built (2026-12-28):** ARCH §9 "The hub on Node", §3 "Clients that do not read".
  - Neither of the two ways: a turn of the event loop for **every** event, not only for those of sockets. Calls from the app overlapped, too.
  - All of the Worker's hub tests also run on Node. `test/shared/` and `test/site.ts` in `apps/server` take the place of Cloudflare.
  - For 13.5: `shouldUpgradeCallback: isConnectorUpgrade` is a must, or requests that offer HTTP/2 get no answer. `toRequest` makes
    the `Request`, so it can also note the address of the connection. Stop in this order: no new connections, `hub.stop()`, wait
    for the app's own `waitUntil` work, close the database.
  - For 13.6: a backup of the file would contain `hub_state`, which D1 must not get. Leave it out.

### 13.5 The server
- **Approach:** `@hono/node-server` (new dependency) with the same `createApp`. Settings from environment variables with zod;
  a clear message and exit when one is wrong.
- **Behind a proxy** three checks look at the address of the request and would fail, because the proxy speaks http to the
  app: CSRF (`Origin` must equal the own origin), HTTPS only, and the node endpoint. One setting `PUBLIC_URL` gives the
  own origin.
- **Visitor's address:** from `X-Forwarded-For` of the own proxy only. Never from `cf-connecting-ip`: anyone could write it
  and get around the lockout.
- **Also:** web app files with the same headers as `_headers`; the daily cleanup; `/health`; a shutdown that ends streams
  properly; the refusal to start twice on the same file.
- **13.1:** version 2 of `@hono/node-server` works with Hono 5 and passes on a client that leaves. At a plain stop, a running
  answer broke off without an error event, so the shutdown has to send one first.
- **As built (2026-12-28):** ARCH §9 "The server", SEC §8 "In the container".
  - Exactly one proxy, and no setting for more: until somebody needs it, a second one is only documented.
  - The hub's tests and the Worker's own tests on Node now run against this server.
  - For 13.6: `lockDatabase` can keep a server out while a file is replaced. Commands that only write rows do not need it.
  - For 13.8: `HOST=0.0.0.0` in the image, and **never publish that port**. Volume for the folder of the database (WAL needs a
    real file system, not a folder of Windows). Caddy must pass `http://` requests to the API on, or refuse them, instead of redirecting them
    (SEC §8). It can compress the web app; streamed answers must not wait for it. Health check: `/health`.
  - `server.stopped` is the last line of a clean stop. On Windows there are no signals, so the test of it runs in CI only.

### 13.6 Admin and backup commands
- **Approach:** `admin:create` and `db:backup` run `wrangler` today. Put the access to the database behind an interface and
  add one for the file. In the container: `docker compose exec … admin-create`, without a shell history of the password.
- **Backup:** a consistent copy while the app runs, checked like today's. **Moving from Cloudflare (D28):** load the file of
  `pnpm db:backup --remote`; the secrets have to be the same.
- **As built (2026-12-28):** ARCH §9 "Commands", DATA "Backups of the container".
  - No interface between the two ways to a database: they share the questions and the statement. For the backup they share
    nothing, because the SQL text needs too much memory on a small VM. SQLite's own copy does not.
  - For 13.8: a volume for `BACKUP_FOLDER`, apart from the one of the database. `admin-create` and `backup` with
    `docker compose exec`, `restore` with `docker compose run --rm` while the app is stopped. The guide has to say how a
    backup gets to another machine.
  - For 13.9: the old database that `restore` leaves has private content, and nothing deletes it.

### 13.7 The same tests on both paths
- **Approach:** the contract tests (OpenAI SDK, stopping, load, sockets) take the server as a parameter. Route tests against
  the Node app where they do not test Cloudflare itself.
- **13.1:** the contract tests ran against Node by replacing only `createTestHarness` in `contract/harness.ts`. They set the
  visitor's address in `cf-connecting-ip`: the harness has to say how each path gets it.
- **Watch out:** time in CI. Run the two paths as separate jobs next to each other.
- **As built (2026-12-28):** ARCH §9 "Tests". All tests of a running llm-hub passed on the container without a change to the product.
  - New: the connector's own program in these tests, on both paths, and a crash of the container's program.
  - `contract/plain-node.test.ts` (13.2) is gone: each of its cases now runs against the real server.
  - For 13.8: the proxy of these tests is a small one of their own. Caddy itself still has to be tried: streaming, leaving
    clients, the connector's socket, and an address that the visitor claims.

### 13.8 Image and Compose file
- **Approach:** like the connector's image: several stages, slim, not root, read-only, no capabilities. `infra/server/` with
  the app and Caddy for HTTPS certificates, volumes for database and certificates, only ports 80 and 443 open.
- **No cloud needed:** tested on a PC, with certificates that Caddy makes itself. The first real deployment is part of 14.4.
- **From Caddy's and Docker's documentation, not tried yet:**
  - Caddy ignores addresses that a visitor claims, unless `trusted_proxies` is set. The lockout needs that.
  - Never `flush_interval -1`: with it, Caddy goes on when the client has left. Event streams are passed on at once anyway.
  - Publish the ports on IPv4 only: with a normal Docker network, all IPv6 visitors would have one address and share a lockout.
- **Docs:** ARCH §8 and §9, a first guide.
- **As built (2026-12-28):** [CONTAINER.md](CONTAINER.md), ARCH §9 "Image and proxy", SECURITY §8 and §12.
  - What the documentation says about invented addresses, leaving clients and event streams is true (Caddy 2.11).
  - All contract tests ran once through the real Caddy. One found a fault: after a refused large upload, the app cut a connection that Caddy
    also uses for others, and the next visitor got a 502. Fixed in `server.ts`, with a test. The only difference left: when
    the app is killed, clients get a 502 instead of a broken connection.
  - The image test passed with the x86 and the ARM image, the second one emulated. An image is about 370 MB on the disk, 90 MB
    compressed. Building the web app works with 1 GB of memory and fails with 512 MB.
  - The Dockerfile installs of the Worker only what its code uses, and turns off pnpm's check before `pnpm run`. That check would
    install the rest, about 100 MB of Cloudflare's tools.
  - For 13.9: Caddy runs as root inside its container, with one right. Nothing limits how many connections one visitor opens.
  - For 14.3: ready images make building on the machine unnecessary.
  - For 14.4: a certificate from Let's Encrypt has never been fetched, because that needs a real domain name.

### 13.9 Security audit of the container path
- **Approach:** as 10.2, for what is new: proxy and forged headers, HTTPS and HSTS, secrets on the VM, rights on the
  database file, open ports, updates of base images, the Node server dependency, use of memory by many
  slow connections. More iterations for the password hash: the limit of 15,000 comes from Cloudflare's CPU time
  (ADR-009), and each hash stores its own number.

---

## Phase 14 — Easy deployment

Background: idea [06](../../ideas/06-easy-deployment.md).

### 14.1 Setup command for Cloudflare
- **Approach:** `pnpm hub:setup` (not `pnpm setup`: that is pnpm's own command). Checks Node, pnpm and the Cloudflare login;
  creates or finds the database; makes missing secrets; migrates; deploys; creates the user; prints what the PC needs.
  Can be repeated: it shows what exists and never replaces a secret by itself.
- **Watch out:** existing secrets cannot be read back. Losing `TOTP_ENC_KEY` or `API_KEY_PEPPER` breaks logins and keys, so
  the user has to store them. Never print them into a log.
- **Tests:** with a stand-in for wrangler, as for `deploy.yml`; then once with a second account.

### 14.2 PC setup without building
- **Approach:** the Compose file uses a published connector image, and still allows building. Separate files or profiles for
  NVIDIA, AMD (`ollama/ollama` has its own image) and no graphics card. Without `nvidia-smi` the dashboards show "no GPU
  data" and no error.
- **Can be tested here:** NVIDIA and no card. AMD only by somebody who has one: say so in the guide.

### 14.3 Releases
- **Approach:** one version number for all parts, `CHANGELOG.md`, a workflow that builds and publishes images when a version
  tag is pushed, for both processor types, with provenance. Settle the version of the first public release.
- **Before each release:** look for new versions of the pinned Docker images, GitHub actions and packages, because nothing
  suggests them (D35).
- **Licence texts:** an image contains other packages, so their licence texts have to be in it (ADR-022).
- **Security:** only this workflow may write packages; actions stay pinned.

### 14.4 Guides
- **On hold** until the maintainer has created the accounts. Skip it.
- **First real deployment (D30):** real certificates, firewall, and memory use, which nobody has tried before: small free VMs
  have about 1 GB.
- **Approach:** one common page for the container and one short page per cloud, because only creating the VM differs: size,
  firewall, domain name, costs with a date, how to delete everything again. Each one followed on a real account.
- **Costs:** never create anything that costs money without asking.

### 14.5 Updating
- **Approach:** one procedure per path: backup, new version, migrations, check, way back. The dashboard shows the version of
  hub and connector and says when they do not fit (the protocol has a version already: PROTO §10).
- **From the audit (10.3):** an owner does not hear of a new version. Accepted until here (SEC §13); settle it in this task.
- **No automatic call** to an outside server to look for updates, unless the maintainer decides so.

### 14.6 Complete documentation
- **Why at the end:** then it describes what really exists. Until then each task keeps its own documents correct, and
  10.5 makes the public ones understandable for strangers.
- **Sources:** the code first; then the documents about today, DECISIONS, ideas, and the archive of version 1, whose
  "As built" parts hold most of the reasons and measurements.
- **Parts:**

  | Part | For | Content |
  |---|---|---|
  | Start | Everybody | What it is, who it is for, comparison, costs, limits |
  | User guide | The owner of an installation | Login and recovery, dashboard, chat, presets, models, aliases, applications and keys, logs, local dashboard |
  | Operation | The same | Deployment on each path, PC setup, updating, backup and restore, changing secrets, costs, troubleshooting |
  | API | Developers of programs that use it | Endpoints, examples, errors, limits, tested clients |
  | Inside | Contributors | Architecture, data model, protocol, both paths, concurrency, decisions |
  | Security | Everybody | Threat model, what is protected and what is not, audits, reporting a problem |
  | Development | Contributors | Local setup, tests, code rules, releases |
  | History | Whoever is curious | Version 1 and 2: spikes, measurements, what was dropped and why |

- **Start with an inventory:** every page, endpoint, command, setting, table, frame and error code from the code, and
  where it is described. The gaps are the work.
- **One place for each fact,** links from everywhere else. New pictures with made-up data.
- **Checks:** all links and commands tried. Worth having in CI: broken links, and settings or commands without a
  description.

### 14.7 Trial by somebody new
- **Approach:** watch without helping; note every place where they stop; fix guide or program.

### 14.8 Security audit of version 2
- **Approach:** as in 10.2 and 13.9, with the same areas, questions and severities, for the whole finished version: parallel
  requests, the local page, both paths, the setup commands, published images, Update and Deploy. Start again from the
  threat model (SEC §1), which has to be correct first.
- **Search for known weaknesses,** too: advisories for all packages and images, and GitHub's code scanning.
- **Findings:** as in 10.3; open ones never go into a file (D20).
- **Then:** close version 2 as ADR-021 says.
