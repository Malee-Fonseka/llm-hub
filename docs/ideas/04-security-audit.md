# 04 — Security audit

**Status:** accepted 2026-12-23, [tasks 10.1–10.3 and 13.9](../ROADMAP.md) · **Added:** 2026-12-22 · **Effort:** medium

## The idea

Check the whole application for security problems, beyond the per-release checklist in SECURITY §14.

## Why it is needed

- Once the code is public, everybody can read it and look for weaknesses.
- Other people will trust it with their prompts and with a connection into their home PC.
- The rules in SECURITY.md were made for one known user on Cloudflare. A product on other clouds has other
  risks.

## Feasibility

Feasible, and the base is good: password plus authenticator app, hashed API keys, CSRF checks, a test that
fails when a secret is logged, and no known vulnerabilities in the production dependencies (`pnpm audit --prod`
on 2026-12-22).

An audit done within the project is not an independent penetration test. The documentation should not claim one.

**Already known, for the container path:** the visitor's address comes from the header `cf-connecting-ip`
(`apps/worker/src/routes/api/http.ts`, `hub/NodeHub.ts`). Cloudflare sets it. Anywhere else a visitor can
write any value into it, and so avoid the login lockout per address. The global lockout would still count.

## Expected development path

**Part 1: the current app, before publishing**
1. Update the threat model for a public product.
2. Go through: login and sessions, API keys, the PC's connection and its token, model output in the browser,
   input limits, logs, build and deploy workflows, dependencies, Git history.
3. Attack the running app locally: wrong origins, forged frames, too large input, many requests at once.
4. Write down every finding with its severity; fix it with a test, or accept it with a reason.

**Part 2: the container, before its first release**
1. Reverse proxy and visitor address, HTTPS, headers.
2. Secrets and database file on the VM, backups, open ports, rights of the container, updates of the image.
3. The [local dashboard](07-local-live-dashboard.md), if it exists by then.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Is the result public, or only the fixes?
- Is an independent review wanted later?
- Automatic checks in CI (code scanning, secret scanning, image scanning): which ones, within $0?
