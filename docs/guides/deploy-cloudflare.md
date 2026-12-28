# Deploy on Cloudflare

**For** owners who want their own llm-hub on the internet, free of charge. **Answers:** how do I put it online?

> **Status:** built. The steps are done by hand: a guided setup command is **planned** (14.1).

**You need** the tools of the [tutorial](../tutorial/getting-started.md) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.
Protect that account with a second factor: whoever gets into it controls your installation.

**Costs:** none. When a daily limit of the free plan is reached, the site stops until 00:00 UTC instead of costing money. One person hardly
gets there.

## 1. Create the database

```shell
pnpm install
pnpm --filter @llm-hub/worker exec wrangler login
pnpm --filter @llm-hub/worker exec wrangler d1 create llm-hub
```

If wrangler offers to add the database to the configuration, say **no**: it is found by its name. It is created near you;
`--location` chooses [another region](https://developers.cloudflare.com/d1/configuration/data-location/).

## 2. Create the tables and deploy

```shell
pnpm db:migrate:remote
pnpm run deploy
```

The output shows the address of your site. Keep this order: without a database of that name, deploying creates a new, empty one.

## 3. Set the secrets

Each one needs a new random value. Do not take the ones from the tutorial.

```shell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

```shell
pnpm --filter @llm-hub/worker exec wrangler secret put NODE_TOKEN
pnpm --filter @llm-hub/worker exec wrangler secret put API_KEY_PEPPER
pnpm --filter @llm-hub/worker exec wrangler secret put TOTP_ENC_KEY
```

**Keep all three in a password manager.** Cloudflare never shows them again, and a backup is of little use without them.

## 4. Create your user and check the site

```shell
pnpm admin:create --remote
pnpm check:live https://llm-hub.<account>.workers.dev
```

The first command asks you to type `yes`. The second one looks at your site from outside: headers, closed APIs, https only.

Open the site and log in. The first login sets up your authenticator app.

## 5. Next steps

1. [Connect the PC](connect-pc.md). Until then, the dashboard says that it is offline.
2. [Make a private copy on GitHub](operate.md#a-private-copy-on-github), if you want to update and deploy with a button.
3. Read [what you have to look after](../reference/security.md#14-what-the-owner-has-to-do).

## If something is wrong

| Symptom | Reason |
|---|---|
| The pages load, but every API answers 500 | A secret is missing or has the wrong format |
| "locked_out" at the login | Too many wrong passwords or codes. Wait for 15 minutes, or for codes up to 24 hours |
| `https_required` | A program uses `http://`. Its key has crossed the network unprotected: replace it |
| The dashboard says "Offline" | [Connect the PC, troubleshooting](connect-pc.md#8-troubleshooting) |
