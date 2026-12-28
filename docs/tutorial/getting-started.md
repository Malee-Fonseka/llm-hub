# Getting started: your first answer

**For** everybody who is new to llm-hub. **Answers:** how do I see it work, from nothing to the first answer?

> **Status:** built. Steps 1–3 work without a graphics card and without an account. Step 4 was tested on Windows 11 with an NVIDIA card.

You will run everything on one computer: the web app, the hub, the connector and Ollama. Nothing is put on the internet and nothing costs
money. At the end you ask a model a question in the chat and through the API.

**You need**

- [Git](https://git-scm.com), [Node.js](https://nodejs.org) 24 or newer, and [pnpm](https://pnpm.io/installation)
- An authenticator app on your phone
- For step 4: Docker, an NVIDIA graphics card, and about 10 GB of free disk space ([details](../guides/connect-pc.md#1-prerequisites))

On Windows, use PowerShell. Run all commands in the project's folder.

## 1. Get the code and make the secrets

```shell
git clone https://github.com/Malee-Fonseka/llm-hub.git
cd llm-hub
pnpm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
```

Open `apps/worker/.dev.vars`. It has three empty values. Make a new random one for each with this command:

```shell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## 2. Create the database and your user

```shell
pnpm db:migrate:local
pnpm admin:create --local
```

The second command asks for a username and a password of at least 16 characters. Leave the password empty to get a generated one, and write
it down: it is shown once.

## 3. Start the web app

```shell
pnpm dev
```

Open <http://localhost:5173> and log in. The first login shows a QR code for your authenticator app, and then 8 recovery codes. Save them:
they let you in when your phone is lost.

You are now on the dashboard. It says that your PC is offline, which is right: nothing answers questions yet.

## 4. Connect the models

Leave `pnpm dev` running and open a second terminal.

1. Start Ollama. The first time, this downloads a few gigabytes.

   ```shell
   cp infra/node/.env.example infra/node/.env
   docker compose -f infra/node/docker-compose.yml --profile debug up -d ollama ollama-debug-port
   ```

   The file only has to exist. The connector in this tutorial has its own one.

2. Make the connector's settings.

   ```shell
   cp apps/connector/.env.example apps/connector/.env
   ```

   Open `apps/connector/.env` and set `NODE_TOKEN` to the same value as in `apps/worker/.dev.vars`.

3. Start the connector.

   ```shell
   pnpm dev:connector
   ```

The dashboard now says **Online**.

## 5. Ask your first question

1. On the **Models** page, choose **Download model** and enter `qwen3:1.7b` (about 1.4 GB).
2. When it is there, switch on **Exposed**. A model is never served before you allow it.
3. Under aliases, create `chat-default` for this model. Programs can use this name, and you can later put another model behind it.
4. Open **Chat** and ask something. The very first answer can take more than a minute, because the graphics driver prepares itself. Later ones
   start within seconds.

## 6. Use the API

1. On the **Apps** page, create an application, open it and create an API key. The key is shown once.
2. Ask a question with any OpenAI SDK. In Python, after `pip install openai`:

   ```python
   from openai import OpenAI

   client = OpenAI(base_url="http://localhost:8787/v1", api_key="llmh_...")
   answer = client.chat.completions.create(
       model="chat-default",
       messages=[{"role": "user", "content": "Say hello"}],
   )
   print(answer.choices[0].message.content)
   ```

3. Look at the **Logs** page. Your request is there with its tokens and times, but without its text: llm-hub never logs that.

## Stop it

Press `Ctrl+C` in both terminals, then stop Ollama. Your models stay.

```shell
docker compose -f infra/node/docker-compose.yml --profile debug down
```

## Where to go next

- Reach your models from anywhere: [deploy on Cloudflare](../guides/deploy-cloudflare.md), which is free, then
  [connect the PC](../guides/connect-pc.md).
- Understand what you have just started: [design](../explanation/design.md).
- Everything the API can do: [API reference](../reference/api.md).
