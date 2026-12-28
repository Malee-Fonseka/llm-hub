# 03 — Deploy on AWS, Azure and GCP with one container; Cloudflare as its own path

**Status:** accepted 2026-12-23, [phase 13 and task 14.4](../ROADMAP.md) · **Added:** 2026-12-22 · **Effort:** large

## The idea

The product can be deployed on the major clouds, with good documentation. There are two paths:

| Path | For | What runs |
|---|---|---|
| **Container** | AWS, Azure, GCP | One container on a small Linux VM: web app, API, hub and an SQLite database file. A second small container (for example Caddy) provides HTTPS |
| **Cloudflare** | The free way, and what runs today | Worker, Durable Object and D1, unchanged |

The PC side (Ollama and connector) is the same for both.

## Why it is needed

- People already have an account with one of these clouds, and may not want Cloudflare.
- The product no longer depends on one company's free offer and its limits.
- The same container also runs at home, which gives a [fully local dashboard](07-local-live-dashboard.md).

**Why one container, and not each cloud's own services:** those would mean one version per cloud to build,
test and document. A VM with Docker is nearly the same everywhere.

## Feasibility

Feasible. It is the largest of these ideas.

**What helps**
- Services do not import Cloudflare or Hono code (ADR-012).
- Most of the hub (queue, limits, encoders, timers) is plain TypeScript that gets its surroundings passed in.
- Hono, the web app, the protocol and the connector can stay as they are.
- D1 is SQLite. Drizzle also supports SQLite files, and its libSQL driver has the `batch()` that the
  repositories use. So the tables and migrations can probably stay.

**What has to be made new**

| Part | Today | In the container |
|---|---|---|
| `hub/NodeHub.ts` (about 670 lines) | Durable Object: hibernating WebSocket, storage, alarm | Node WebSocket server, storage in SQLite, normal timers |
| Start, settings, static files | Worker entry point and bindings | Node server and environment variables |
| Database connection | `drizzle-orm/d1` | An SQLite file |
| Daily cleanup | Cron trigger | Timer in the process |
| `admin:create`, `db:backup` | Through `wrangler` | Directly on the database file |
| Visitor's address | `cf-connecting-ip` | From the own reverse proxy only, see [04](04-security-audit.md) |

**Risks**
- A Durable Object holds back other events while it reads or writes its storage. Node does not, so the port can
  bring race conditions that cannot happen today ([05](05-concurrency-and-parallelism.md)).
- Only one copy of the container may run: the queue and the connection to the PC live in its memory. An update
  is therefore a short interruption.
- Two paths have to stay equal. The same tests should run against both.

**Hosting**

| Cloud | Cost, as found on 2026-12-22 |
|---|---|
| Cloudflare | Free, no server to look after |
| AWS | New accounts get [up to $200 credit for 6 months](https://aws.amazon.com/free/faqs/), then it costs money |
| Azure | Free account with [750 hours a month of a small VM](https://learn.microsoft.com/en-us/azure/cost-management-billing/manage/create-free-services), for a limited time |
| GCP | [One small VM in three US regions](https://docs.cloud.google.com/free/docs/free-cloud-features) stays free. A public IP address may cost extra: check |

- Every VM needs a domain name, because logging in works only over HTTPS.
- The VM's updates, firewall and backups become the user's job.
- Oracle was "if possible" in the first wish and is not in the chosen direction. The same container should run
  there too, but the free ARM offer was [reported as halved in 2026](https://linuxiac.com/?p=214114), and
  idle VMs can be taken back.
- Services such as Cloud Run fit less well: a WebSocket ends there
  [after 60 minutes at most](https://docs.cloud.google.com/run/docs/triggering/websockets), and the database
  file needs a disk that stays.

## Expected development path

1. New ADR: two paths, SQLite in the container. It replaces the Postgres mapping in ARCHITECTURE §9.
2. A small experiment first: the connector connects to a Node hub and one answer streams through and can be
   cancelled. It shows whether the rest is worth doing.
3. Put what differs behind interfaces, without changing the Cloudflare path.
4. Build the Node side: hub, database, cleanup, settings, admin and backup commands.
5. Run the existing tests against both paths.
6. Image and Compose file with HTTPS; test it on one cloud, then on the others.
7. One guide per cloud, short, because only creating the VM differs.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Is Oracle officially supported, only mentioned, or left out?
- Should moving the data from Cloudflare to a container (and back) be possible?
- Which cloud first?
- Image for ARM as well as x86? ARM VMs are often cheaper.
