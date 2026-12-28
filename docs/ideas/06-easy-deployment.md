# 06 — Easy deployment

**Status:** accepted 2026-12-23, [phase 14](../ROADMAP.md) · **Added:** 2026-12-22 · **Effort:** medium

## The idea

Somebody who does not know the project can install it, connect a PC and update it later by following one short
page.

## Why it is needed

- It decides whether other people use the product at all.
- Today the README has about ten steps by hand for Cloudflare and the PC: create a database, copy its id into a
  file, make and store three secrets, build the connector.

## Feasibility

Feasible. There are three parts:

| Part | Today | Possible |
|---|---|---|
| Cloudflare | Steps by hand with `wrangler` | A guided setup command that creates the database, makes the secrets, applies the migrations, deploys and creates the user |
| AWS, Azure, GCP | Not possible | Create a VM, point a domain name at it, copy one Compose file, `docker compose up -d` ([03](03-deploy-on-major-clouds.md)) |
| The PC | Builds the connector itself; needs an NVIDIA card | Download a ready connector image; choose NVIDIA, AMD or no graphics card |

- Cloudflare's one-click button creates D1 databases and Durable Objects, but
  [does not fully support monorepos](https://developers.cloudflare.com/workers/platform/deploy-buttons/) like
  this one. A setup command is the safer way.
- What stays with the user on a VM: a domain name, the firewall, system updates and backups.
- Live graphics card numbers come from `nvidia-smi`. Without an NVIDIA card the app has to work without them.

## Expected development path

1. Setup command for Cloudflare. It does not need the container.
2. Ready connector image, and Compose variants for the PC.
3. With [03](03-deploy-on-major-clouds.md): published container image, Compose file with HTTPS, first login
   without a command line tool if that is safe.
4. One way to update for each path, with a backup before database changes.
5. Test the guide with somebody who has never seen the project.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Where are the images published? GitHub's registry fits best if the repository is public there.
- Which systems for the PC: Windows and Linux only, or macOS too? Docker on a Mac cannot use its graphics
  chip, so Ollama would run outside Docker there.
- How does the user learn about a new version, and that connector and hub fit together?
