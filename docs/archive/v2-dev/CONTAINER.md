> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# llm-hub on your own machine or VM

This is the second way to run llm-hub, instead of Cloudflare: one Linux machine with Docker, and two containers. One is the
app with its database file, the other is [Caddy](https://caddyserver.com), which provides HTTPS and renews the certificate by itself.

> **State:** built and tested on a PC, with certificates that Caddy made itself. Nobody has tried it on a cloud or with a
> real domain name yet ([roadmap](ROADMAP.md), 14.4). A security audit of this path is still to come (13.9).

The PC with the graphics card stays as it is: Ollama and the connector run there, and connect to this machine.

## 1. What you need

- **A Linux machine that is always on,** x86 or ARM, with Docker 25 or newer and its Compose plugin. The app needs little: about 40 MB of memory at
  rest. A VM at a cloud can cost money: look at the prices first, and set a spending limit.
- **A domain name** that points to it, with an `A` record. **No `AAAA` record:** the site is reachable over IPv4 only, because
  otherwise Docker would hide who is visiting ([SECURITY §8](SECURITY.md#8-http-security-headers)).
- **Ports 80 and 443** open in the firewall, for everybody. Port 80 is needed for the certificate. Open port 22 (SSH) only for
  yourself, and nothing else.
- **No second proxy** in front, such as a load balancer or a content network. All visitors would have its address, and
  share one lockout.

## 2. Start it

Run these commands on that machine, in the folder of the code.

1. Create the settings file.

   ```shell
   cp infra/server/.env.example infra/server/.env
   chmod 600 infra/server/.env
   ```

2. Fill in `infra/server/.env`: your domain name, and three secrets. Make each secret anew:

   ```shell
   openssl rand -base64 48
   openssl rand -base64 32
   openssl rand -base64 32
   ```

   The first is for `NODE_TOKEN`, the others for `TOTP_ENC_KEY` and `API_KEY_PEPPER`. Keep all three in a password manager.
   Without them, login codes and API keys stop working, also those of a backup.

3. Build and start. The first time, this downloads a few hundred megabytes and needs about 1 GB of free memory. On a smaller
   machine, [build somewhere else](#build-somewhere-else).

   ```shell
   docker compose -f infra/server/docker-compose.yml up -d --build --wait
   ```

4. Create your user. The password is not shown while you type it.

   ```shell
   docker compose -f infra/server/docker-compose.yml exec app node dist/main.cjs admin-create
   ```

5. Open `https://<your domain>` and log in. The first login asks you to add the account to an authenticator app.

**When the page does not open:** see what Caddy says about the certificate.

```shell
docker compose -f infra/server/docker-compose.yml logs caddy
```

Usually the domain name does not point to this machine yet, or port 80 is closed. Caddy tries again by itself.

### Build somewhere else

For a machine with little memory, build the image on your computer, in the same version of the code. Choose the processor of the machine:
`linux/amd64` for x86 or `linux/arm64` for ARM.

```shell
docker build --platform linux/arm64 -f apps/server/Dockerfile -t llm-hub-server:local .
docker save -o llm-hub-server.tar llm-hub-server:local
```

Copy the file to the machine, for example with `scp`, and load it there. Then start **without** `--build`, also after an update.
The machine still needs the code, for the settings.

```shell
docker load -i llm-hub-server.tar
docker compose -f infra/server/docker-compose.yml up -d --wait
```

## 3. Connect the PC

As in the [README](PROJECT_README.md#3-connect-the-pc), with `HUB_URL=wss://<your domain>/node/connect` and the same `NODE_TOKEN`.

## 4. Back up

Backups are not made by themselves, and old ones are not deleted. Make one regularly, and before every update:

```shell
docker compose -f infra/server/docker-compose.yml exec app node dist/main.cjs backup
```

It works while the site is running, and says the name of the file. **Copy it to another machine:** a backup next to the database is
lost with it. First from the container to the folder where you are:

```shell
docker compose -f infra/server/docker-compose.yml cp app:/backups/<file> .
```

Then from there to your computer, for example with `scp`. The file holds your chats and the hash of your password, so keep it private.
What is in it, and what is not: [DATA_MODEL](DATA_MODEL.md#backups-of-the-container).

## 5. Restore a backup, or move from Cloudflare

The site has to be stopped meanwhile. `<file>` is the backup from this machine, or one from `pnpm db:backup --remote`
(read [how to move](DATA_MODEL.md#moving-from-cloudflare-to-the-container) first).

1. If the file is not in the volume for backups yet, bring it there:

   ```shell
   docker compose -f infra/server/docker-compose.yml run --rm -T app sh -c 'umask 077; cat > /backups/<file>' < <file>
   ```

   Not with `docker compose cp`: then the file belongs to root, and the app cannot read it.

2. Stop, restore, start:

   ```shell
   docker compose -f infra/server/docker-compose.yml stop
   docker compose -f infra/server/docker-compose.yml run --rm app node dist/main.cjs restore <file>
   docker compose -f infra/server/docker-compose.yml up -d --wait
   ```

The old database stays next to the new one, and the command says its name. Delete it when everything works:

```shell
docker compose -f infra/server/docker-compose.yml exec app rm /data/<name>
```

## 6. Update

llm-hub does not update itself. Look for new versions from time to time: one can close a security hole. The site is away
for some seconds, and running answers break off.

1. Make a backup (above).
2. Get the new version and start it. It updates the database by itself.

   ```shell
   git pull
   docker compose -f infra/server/docker-compose.yml up -d --build --wait
   ```

   The image of the old version stays on the disk without a name. `docker image prune` deletes all such images.

3. Update [the PC](LOCAL_NODE.md), too.

A new version can change the database so that an older one refuses to start with it. To go back, take the older code **and**
restore the backup from before.

**The machine itself is your job, too:** security updates of Linux and of Docker.

## 7. Stop, or remove everything

`docker compose -f infra/server/docker-compose.yml down` stops the site and keeps the data. With `--volumes` it also **deletes the database, all backups
on this machine and the certificate**, and nothing brings them back.
