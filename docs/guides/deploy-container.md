# Deploy as a container

**For** owners who want to run llm-hub on a machine of their own instead of Cloudflare. **Answers:** how do I set it up and look after it?

> **Status: partial.** Built and tested on a PC, with certificates that Caddy made itself. **Not tried yet:** a cloud, a real domain name and
> real ARM hardware (14.4). **The security audit is open** (13.9): use it to try things out, not for real use on the open internet.
> Guides for AWS, Azure and GCP, and ready-made images, are **planned**.

Two containers run on one Linux machine: the app with its database file, and [Caddy](https://caddyserver.com), which provides HTTPS and renews
the certificate. The PC with the graphics card connects to this machine as it would to Cloudflare.

## 1. What you need

- **A Linux machine that is always on,** x86 or ARM, with Docker 25 or newer and its Compose plugin. The app needs about 40 MB of memory at
  rest, and building it about 1 GB. A machine at a cloud can cost money: look at the prices first, and set a spending limit.
- **A domain name** with an `A` record that points to it, and **no `AAAA` record**. The site works over IPv4 only
  ([why](../reference/security.md#8-http-security-headers)).
- **Ports 80 and 443** open for everybody. Port 80 is needed for the certificate. Open port 22 only for yourself, and nothing else.
- **No second proxy** in front, such as a load balancer: all visitors would share one lockout.

## 2. Start it

Run these commands on that machine, in the project's folder.

1. Create the settings file.

   ```shell
   cp infra/server/.env.example infra/server/.env
   chmod 600 infra/server/.env
   ```

2. Fill in `infra/server/.env`: your domain name and three new secrets. The first is for `NODE_TOKEN`, the others for `TOTP_ENC_KEY` and
   `API_KEY_PEPPER`. Keep them in a password manager.

   ```shell
   openssl rand -base64 48
   openssl rand -base64 32
   openssl rand -base64 32
   ```

3. Build and start.

   ```shell
   docker compose -f infra/server/docker-compose.yml up -d --build --wait
   ```

4. Create your user. The password is not shown while you type.

   ```shell
   docker compose -f infra/server/docker-compose.yml exec app node dist/main.cjs admin-create
   ```

5. Open `https://<your domain>` and log in. The first login sets up your authenticator app.

If the page does not open, ask Caddy. Usually the domain name does not point to the machine yet, or port 80 is closed.

```shell
docker compose -f infra/server/docker-compose.yml logs caddy
```

### Build on another computer

For a machine with little memory. Choose its processor: `linux/amd64` for x86 or `linux/arm64` for ARM.

```shell
docker build --platform linux/arm64 -f apps/server/Dockerfile -t llm-hub-server:local .
docker save -o llm-hub-server.tar llm-hub-server:local
```

Copy the file to the machine, for example with `scp`. Load it there and start **without** `--build`. The machine still needs the project's folder
for the settings.

```shell
docker load -i llm-hub-server.tar
docker compose -f infra/server/docker-compose.yml up -d --wait
```

## 3. Connect the PC

Follow [connect the PC](connect-pc.md), with `HUB_URL=wss://<your domain>/node/connect` and the same `NODE_TOKEN`.

## 4. Look after it

[Operate](operate.md) says how to [back up](operate.md#back-up), [restore](operate.md#restore), [update](operate.md#update) and
[move from Cloudflare](operate.md#move-from-cloudflare-to-the-container). Three things are your job, and nothing does them for you: backups,
updates of llm-hub, and security updates of Linux and Docker.

## 5. Stop, or remove everything

```shell
docker compose -f infra/server/docker-compose.yml down
```

This stops the site and keeps the data. With `--volumes` it also **deletes the database, all backups on this machine and the certificate**, and
nothing brings them back.
