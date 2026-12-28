# Security

**For** owners who want to know what they rely on, and contributors. **Answers:** what is protected against whom, how, and what is not
protected.

> **Status:** the design below is built. The **Cloudflare path** was audited in phase 10, and every finding was fixed or is listed as
> accepted (§13). The **container path is not audited yet** (13.9): do not put it on the open internet for real use before that. A final
> audit of the whole version 2 (14.8) is planned. All audits are internal and are not penetration tests.

**To report a problem,** do not open an issue: [how to report one privately](../../.github/SECURITY.md).

## 1. Threat model

An installation has one user, but it is on the public internet and controls a graphics card on that person's PC. The code is public, so
nothing may depend on an attacker not knowing how it works.

### 1.1 What is protected

| What | Threat | Main controls |
|---|---|---|
| Admin account | Guessed password, stolen session | Long password and second factor, lockout (§2), strict cookies (§3), CSRF checks (§4) |
| API keys | Leak, guessing | 256-bit secrets, only an HMAC stored, expiry, limits per key (§5) |
| Node token | Somebody else plays the PC | Long secret, every connection logged (§6) |
| The PC | The cloud side makes it do something | Outgoing connection only, a fixed list of commands, no shell (§12) |
| Chats | Read by others | Admin only, never logged (§11), no scripts from elsewhere (§8) |
| GPU time | Used up by others | Limits per key and for the queue, pause |
| Code and deployment | Changed code reaches an installation | Pinned actions, deployment only by hand (§13) |

### 1.2 Who could attack

A stranger with the address and the public code. Somebody with a leaked API key. A web page that the owner visits. A contributor with a
harmful pull request. A supplier of a package, image or model. Somebody inside the Cloudflare or GitHub account. And the owner, by mistake.

### 1.3 If one part is taken over

| Part | The attacker can | The attacker cannot | Stop it |
|---|---|---|---|
| **An API key** | Ask the models it allows, within its limits | Read chats, logs or other keys | Revoke the key |
| **An open session** | Do everything in the web app, and **create API keys that outlive the session** | Change the password without knowing it, see existing keys or secrets | Change the password, then check the Changes log and revoke unknown keys |
| **The node token** | Connect in place of the PC, read the prompts sent to it and invent answers | Log in, use `/v1`, ask for stored chats | Set a new token. That also ends the open connection |
| **The cloud side** | Read and change everything stored, read every prompt from then on. On the PC: send prompts, and download, delete, load and unload models | Run a program on the PC, or read or write its files | Stop the connector first, secure the account, then replace all secrets, the password and all keys |
| **The PC** | Read every prompt sent to it, invent answers, use the node token | Read stored chats, logs or the login | Set a new token in the cloud only, clean the PC, then give it the new one |
| **The repository** | Change the code, and deploy it where the deployment token is | Reach installations with their own copy before their owners update | Delete the deployment token at Cloudflare, then secure the account |

The commands that the cloud side can send are `hubFrames` in `packages/protocol`. A test fails when that list changes, so that this
section is read again.

### 1.4 What the owner has to do

- Protect the Cloudflare and GitHub accounts with a second factor: they are as powerful as the admin login.
- Install updates. An installation does not update itself and does not say that a new version exists.
- Keep the secrets (§7) and recovery codes in a password manager, and backups private.
- Give each program its own key, with limits and only the models it needs.
- Keep the PC up to date: system, Docker and graphics driver. Download models only from sources you trust.
- Look at the logs after anything unusual.

### 1.5 What llm-hub does not protect against

- **Cloudflare itself.** Connections are encrypted, but its servers handle prompts and answers in the clear and store chats readable.
- **Malware on the PC,** or other people with access to it.
- **Several users.** Whoever logs in sees everything.
- **Wrong or harmful answers.** A model can only write text: llm-hub gives it no tools.
- **A locked login for new browsers** while somebody guesses passwords. Known browsers and open sessions are not affected.
- **An overload with very many requests.** On Cloudflare's free plan the site then stops until 00:00 UTC, without costs.

## 2. Admin authentication

- **Bootstrap:** one admin, created with a command, not on a page. There is no sign-up.
- **Password:** at least 16 characters, or generated (24 characters, about 143 bits). Never taken from the command line's arguments.
  A generated one is shown once, on the terminal and not in the normal output, which may be kept in a file.
- **Hash:** PBKDF2-SHA256 with 15,000 iterations and a random salt. This is **below common recommendations**, because Cloudflare's free plan
  allows 10 ms of CPU per request (ADR-009). The second factor, the long password and the lockout make up for it. Each hash stores its
  number of iterations and is renewed at the next login when the number is raised.
- **Second factor:** mandatory codes from an authenticator app (TOTP: 6 digits, 30 s, one step of tolerance). A code works once. The secret
  is stored encrypted. Eight recovery codes of 50 bits, each for one use, are stored as hashes.

**Lockout.** 429 `locked_out` until the oldest failure is out of the window:

| Who is counted | Limit | Locks |
|---|---|---|
| One address, or one IPv6 network (/64) | 5 failures in 15 min | Everything that checks a password or code |
| All strangers together | 20 wrong passwords in 15 min | Password logins of strangers |
| All strangers together | 20 wrong codes in 24 h | Codes of strangers, not recovery codes |
| One known browser | 5 in 15 min, and 20 in 24 h for codes | Only this browser |

- A browser becomes **known** with a full login, by a signed cookie that lasts 180 days. It opens nothing: it only gives the browser its own
  place in the counting, so that strangers cannot lock the owner out. A password change ends all of them.
- An attempt is counted as failed **before** the password is checked, so attempts at the same moment cannot pass a limit together.
- An unknown username takes as long as a known one. The attempted name is never stored.
- Every login, failure and change is in the audit log.

## 3. Sessions

- 32 random bytes, stored only as SHA-256. Cookie: `__Host-session`, `Secure`, `HttpOnly`, `SameSite=Strict`.
- A full session lives 7 days at most, and 24 h without use. After the password only, it lives 15 minutes and opens only the code step.
- Each step of the login gives a new token, and so do a password change and "Sign out other sessions". So a copied cookie ends, too.
- A login that runs at the same time as a password change cannot bring back the old password or get a full session.
- Every `/api` route needs a full session unless it is listed as an exception. Unknown paths do, too.

## 4. CSRF

Every changing request on `/api`, the login included, needs all three: the `SameSite=Strict` cookie, an `Origin` equal to the site's own, and
`Content-Type: application/json`. Otherwise it gets 403 before any other work. `/api` never sends CORS headers.

## 5. API keys

Format: `llmh_<keyId>_<secret>`. The id is public and used to look the key up. The secret has 32 random bytes.

- Stored are an HMAC-SHA256 with `API_KEY_PEPPER` and the last 4 characters. The key is shown once.
- Every failure gives the same 401. The reason is only in the server's log.
- The check covers every path under `/v1`, before the body is read. A database error is 503, never 401.
- Revoking stops new requests. Accepted ones finish.
- A list of allowed models that cannot be read counts as "none", never as "all".
- `/v1` sends no CORS headers: keys do not belong into browser code.

## 6. Node token

- `NODE_TOKEN` has at least 32 characters and is the same in the cloud and on the PC. It is compared in constant time.
- Without it, or with another secret missing, the app answers 500 on all its endpoints.
- Every connection is in the audit log, at most 5 per minute, so that it cannot be flooded.
- **A new token ends the open connection.** The hub keeps the hash of the token with the socket. On Cloudflare this takes up to about
  5 minutes. [How to change it](../guides/operate.md#change-a-secret).

## 7. Secrets

| Secret | Make it with | When it is changed |
|---|---|---|
| `NODE_TOKEN` | `openssl rand -base64 48` | The PC needs the new one |
| `API_KEY_PEPPER` | `openssl rand -base64 32` | **All API keys stop working** |
| `TOTP_ENC_KEY` | `openssl rand -base64 32` | **The authenticator stops working,** and known browsers are forgotten |
| `CLOUDFLARE_API_TOKEN` | Cloudflare's dashboard | Only for the Deploy workflow of a private copy. May edit this Worker and D1, expires after a year |

Keep them in a password manager: Cloudflare never shows them again. Where each one goes: [configuration](configuration.md).

## 8. HTTP security headers

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
  font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
Strict-Transport-Security: max-age=31536000
Cache-Control: no-store            (on /api and /v1)
```

The web app loads nothing from other sites.

**HTTPS only.** `/api`, `/v1` and `/node` refuse plain `http://` with 403 `https_required` instead of redirecting: with a redirect, the key
or password would already have crossed the network, and nobody would notice. Only local host names are exempt. The connector refuses a
`ws://` address for the same reason.

**The container's proxy**

- There must be **exactly one** proxy, the Caddy of the installation. It drops what a visitor claims in `X-Forwarded-*` and writes the
  address itself. The server believes only the last entry.
- **Nobody but the proxy may reach the server's port.** Whoever does could invent an address for each guess and get around the lockout.
- With a second proxy in front, all visitors would share one address and one lockout.
- **IPv4 only.** Docker would give all IPv6 visitors the same address. So the domain must have no `AAAA` record.

## 9. Untrusted model output

An answer is text from an unknown source. `components/markdown.tsx` is the only place that formats it: without raw HTML, with images shown
as links, and with unsafe links shown as text. Reasoning is plain text.

## 10. Input limits

| What | Limit |
|---|---|
| Body of `/v1` | 1 MB, 200 messages |
| Body of `/api` | 16 KB, for chat messages 256 KB |
| A chat message | 32,000 characters |
| An answer from the PC | 1 MB, thinking included |

Reading stops at the limit, also when the client did not announce the size.

## 11. Logging and privacy

- Logs hold request ids, routes, status, times, error codes and public key ids.
- **Never logged:** passwords, codes, session tokens, API keys, the node token, prompts, answers, chat titles.
- User text never goes into an address, because Cloudflare logs those.
- A failed query is logged without its values. Ollama's messages are cut and cleaned of file paths.
- **Tests check this:** `test/log-guard.ts` looks at every log line of every test and fails on a secret or private text. New tests write private
  text as `…-TEXT` (`PROMPT-TEXT`), so that the guard recognises it.

## 12. The PC side

- **Ollama** publishes no port. Only the connector reaches it.
- **Containers** have no special rights. The connector runs as a normal user with a read-only file system. Ollama runs as root inside its
  container, without root's special rights.
- **Images are pinned by digest,** because a tag can be moved to other content.
- **Downloads only from known places.** The first part of a model name can be the address of a server, so a name alone could make the PC
  call any server. Allowed are Ollama's library and Hugging Face. Others are added on the PC (`MODEL_SOURCES`), not from the cloud.
- **Frames** never run a shell command, and model names are checked before use.

**The local page** (`http://localhost:8790`) has no login, so these checks decide (`local/guard.ts`):

| Threat | Protection |
|---|---|
| Another website in the owner's browser | Requests from other origins get 403. No CORS headers |
| A foreign name that points to this PC | `Host` has to be a local name with the right port |
| Another device | The port is bound to `127.0.0.1` |
| Harmful names of models | Shown as text, never as HTML |
| Too many viewers | 8 viewers, 32 connections |

It shows numbers only. Every program and user of this PC can read them. On Linux it needs Docker 28.3.3 or newer: older ones can let other
devices reach a local port.

**The machine of the container path:** both containers are read-only and without special rights. The app is not root and can write only to
its two volumes. Caddy runs as root with one right, to open ports below 1024. Whoever can use Docker on that machine can read everything.

## 13. Dependencies and CI

- The lockfile is committed. CI fails on known weaknesses of high or critical severity in what is deployed.
- Actions and images are pinned. They are updated by hand for a release, so a fix in a base image arrives only with a new version.
- CI for pull requests gets no secrets and may only read. Deploy and Update run only in a private copy and only by hand.
- Only the two steps that talk to Cloudflare get the deployment token, and their job uses no cache.
- CI checks only the commit that started it. Update runs it on the branch `update`, so a new version cannot write to the cache of `main` before
  it has passed.
- A test looks for ids, addresses and e-mail addresses of an installation in every file.

**Known and accepted**

| What | Why |
|---|---|
| llm-hub does not say that a new version exists | Needs releases first (14.3), then 14.5 |
| A moderate report about an old `esbuild` inside `drizzle-kit` (GHSA-67mh-4wv8-2f99) | Concerns a development server that is never started, and is not deployed |

## 14. Security checklist

Every row is a test or a step of CI, so a green run means that it holds.

| What | Proven by |
|---|---|
| All `/api` routes need a session, except the listed ones | `worker/test/api-access.test.ts` |
| CSRF: wrong or missing origin, form content type | `worker/test/csrf.test.ts` |
| Lockout for addresses, networks and strangers; known browsers stay free | `worker/test/auth-service.test.ts`, `auth-routes.test.ts`, `worker/contract/attacks.test.ts` |
| A copied cookie ends; a login during a password change gets nothing | `worker/test/auth-routes.test.ts`, `auth-service.test.ts` |
| Every bad API key gets the same 401 | `worker/test/apikey-auth.test.ts` |
| One busy key does not keep others out; the quota holds as documented | `worker/contract/attacks.test.ts`, `worker/test/inference.test.ts`, `usage.test.ts` |
| A new node token ends the connection; a false PC cannot fill the log | `worker/test/node.test.ts`, `node-audit.test.ts` |
| Bodies are not read beyond their limit | `worker/test/read-text.test.ts` |
| A client that does not read cannot fill the memory | `worker/test/unread.test.ts` |
| No secret or private text in logs | `test/log-guard.ts` in the Worker and the connector |
| Security headers on pages and APIs | `web/test/headers.test.ts`, `worker/test/http-surface.test.ts` |
| The commands for the PC are the documented ones | `protocol/test/frames.test.ts` |
| Downloads only from known places; limited work for the PC | `connector/test/sources.test.ts`, `ops-queue.test.ts` |
| Images pinned, containers without rights, ports only local | `connector/test/docker.test.ts` |
| The local page serves only this PC and holds no private text | `connector/test/local.test.ts`, `history.test.ts` |
| Container: no invented addresses, settings named without values, only Caddy reachable | `server/test/server.test.ts`, `settings.test.ts`, `docker.test.ts`, `test/image/` |
| Nothing of an installation in the repository | `worker/contract/no-settings.test.ts` |
| Deploy and Update only in a private copy | `worker/contract/workflows.test.ts` |
| No known weakness of high severity in packages | Last step of `ci.yml` |

After a deployment, `pnpm check:live <address>` checks the headers, the closed APIs and the refusal of plain `http://` from outside.
