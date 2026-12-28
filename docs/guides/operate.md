# Operate an installation

**For** owners. **Answers:** how do I back up, restore, update, go back, and change secrets?

> **Status:** built for both ways to deploy, unless a section says otherwise. **Planned:** a notice about new versions (14.5). There are no
> automatic backups.

Commands for **Cloudflare** run in the project's folder on your PC. Commands for the **container** run on its machine, and `compose` below is
short for `docker compose -f infra/server/docker-compose.yml`.

## Regular work

| How often | What |
|---|---|
| Every week, and before each update | [Back up](#back-up) |
| From time to time | Look for a [new version](#update). It can close a security hole, and nothing tells you about it |
| After anything unusual | Logs page: Security for logins, Changes for keys, PC for connections |
| When a program is not used any more | Revoke its API key |

## Back up

A backup holds your chats and the hash of your password: keep it private. It does **not** hold the three secrets. Keep those in a password
manager, or login codes and API keys in the backup do not work. Nothing deletes old backups.

**Cloudflare.** Saves a checked file in `backups/`:

```shell
pnpm db:backup --remote
```

**Container.** Works while the site is running, and prints the name of the file:

```shell
docker compose -f infra/server/docker-compose.yml exec app node dist/main.cjs backup
docker compose -f infra/server/docker-compose.yml cp app:/backups/<file> .
```

Then copy it to another machine. A backup next to the database is lost with it.

## Restore

**After every restore:** log in again, and look at the API keys. A key that was revoked after the backup **works again**. Revoke it.

### Cloudflare, a mistake in the last 7 days

Cloudflare can put the live database back to an earlier moment. Everything after it is gone. The command prints a bookmark that undoes it.

```shell
pnpm --filter @llm-hub/worker exec wrangler d1 time-travel restore DB --timestamp=2026-12-20T18:00:00Z
```

### Cloudflare, from a file

> **Partial:** loading a file into a new database was tried. Switching a live site to it (steps 3–5) was not.

1. Create a new database. If wrangler offers to change the configuration, say no.

   ```shell
   pnpm --filter @llm-hub/worker exec wrangler d1 create llm-hub-restored
   ```

2. Load the file. If a statement fails, nothing is loaded.

   ```shell
   pnpm --filter @llm-hub/worker exec wrangler d1 execute llm-hub-restored --remote --file ../../backups/<file>.sql
   ```

3. In `apps/worker/wrangler.jsonc`, change `database_name` to `llm-hub-restored`.
4. Run `pnpm db:migrate:remote`, then `pnpm run deploy`.
5. When everything works, delete the old database in Cloudflare's dashboard.

### Container

`<file>` is a backup from this machine, or one from Cloudflare.

1. If the file is not in the backup volume, bring it there. Do not use `cp`: the app could not read the file.

   ```shell
   docker compose -f infra/server/docker-compose.yml run --rm -T app sh -c 'umask 077; cat > /backups/<file>' < <file>
   ```

2. Stop, restore and start.

   ```shell
   docker compose -f infra/server/docker-compose.yml stop
   docker compose -f infra/server/docker-compose.yml run --rm app node dist/main.cjs restore <file>
   docker compose -f infra/server/docker-compose.yml up -d --wait
   ```

3. The old database stays next to the new one, and the command prints its name. Delete it when everything works.

   ```shell
   docker compose -f infra/server/docker-compose.yml exec app rm /data/<name>
   ```

If something is wrong with the file, the old database stays in use.

## Update

Make a [backup](#back-up) first. Running answers break off during an update.

**Cloudflare**

```shell
git pull
pnpm install
pnpm db:migrate:remote
pnpm run deploy
```

**Container.** It updates its database by itself:

```shell
git pull
docker compose -f infra/server/docker-compose.yml up -d --build --wait
```

**The PC,** for both:

```shell
git pull
docker compose -f infra/node/docker-compose.yml up -d --build
```

## Go back to the version before

**Cloudflare.** This changes the code only. Older code works with a newer database, except for versions from before migration `0004`.

```shell
pnpm --filter @llm-hub/worker exec wrangler rollback
```

**Container.** An older version can refuse to start with a newer database. Take the older code **and** restore the backup from before.

## A private copy on GitHub

> For Cloudflare only.

With a private repository of your own, one button takes over a new version and another one deploys it. It has to be **private**, because its logs
show the address of your site. GitHub's "Fork" button does not work for this: a fork of a public repository is public.

**Set it up once**

1. Create a new repository on GitHub: private and empty.
2. Get the code and send it there. The third line makes sure that nothing is sent to the public repository by mistake.

   ```shell
   git clone --origin upstream https://github.com/Malee-Fonseka/llm-hub.git my-llm-hub
   cd my-llm-hub
   git remote set-url --push upstream nothing-is-sent-there
   git remote add origin <address of your private repository>
   git push -u origin main
   ```

3. In Cloudflare's dashboard: Manage account → Account API tokens → Create token. Give it the role **Editor** on the Worker `llm-hub` and **D1
   Edit**, for one year. The Worker has to exist already.
4. In your repository, add the secret and the two variables of [configuration §5](../reference/configuration.md#5-private-copy-on-github).

Only you should have write access: every workflow there can read the token.

**Take over a new version**

1. Actions → **Update** → Run workflow, on `main`. It merges the new version, runs all checks, and only then moves `main`. Nothing is live yet.
2. Read the summary of the run. It lists the new commits, and says whether the database or the PC side has changed.
3. If the database changes, make a backup.
4. Actions → **Deploy** → Run workflow, on `main`. Tick the box if you made a backup. Without it, the run stops when a migration is waiting.
5. If the summary says so, update the PC.

**When Update stops,** `main` stays as it was:

| Reason | What to do |
|---|---|
| Files in `.github/workflows` have changed. They decide who gets which token | Look at the change, then merge on your PC with the commands from the summary |
| Your own changes conflict | Merge on your PC: `git fetch upstream`, `git merge upstream/main`, solve the conflicts, `git push` |
| A check fails | Open the run that the summary links to: the checks are a CI run of their own, on the branch `update`. Fix it there, or wait for the next version |

## Change a secret

What stops working with each one: [security §7](../reference/security.md#7-secrets).

1. Set the new value. Cloudflare: `pnpm --filter @llm-hub/worker exec wrangler secret put <name>`. Container: change `infra/server/.env` and run
   `compose up -d --wait`.
2. For `NODE_TOKEN`: change `infra/node/.env` on the PC and run `docker compose -f infra/node/docker-compose.yml up -d connector`.

If you think that somebody has a key, password or token, read [what to do for each](../reference/security.md#13-if-one-part-is-taken-over).

## Move from Cloudflare to the container

> **Partial:** tried with a local Cloudflare database, not with a deployed one. There is no way back.

1. Update the Cloudflare installation. The container must have the same version or a newer one.
2. Pause the PC in the web app: what is written after the backup does not move.
3. Make a backup with `pnpm db:backup --remote`, and copy it to the new machine.
4. [Set up the container](deploy-container.md) with **the same `TOTP_ENC_KEY` and `API_KEY_PEPPER`**.
5. [Restore the file](#container), and log in.
6. Set `HUB_URL` on the PC and the address in your programs to the new site. Their API keys stay.
7. Delete the Cloudflare installation when everything works.

## Check a site

| Command | Does |
|---|---|
| `pnpm check:live <address>` | Checks headers, closed APIs and https from outside |
| `pnpm load:test <address> [model] [--parallel <n>]` | Sends 64 to 87 questions and measures the speed. Asks for an API key, which needs a limit of 100 requests per minute. Keeps the graphics card busy for a minute or more |
