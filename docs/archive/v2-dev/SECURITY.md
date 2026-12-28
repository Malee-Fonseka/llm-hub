> **ARCHIVED: version 2 as documented until 2026-12-28,** before the documentation was rewritten. A frozen copy, kept for
> history. **Do not follow it and do not update it.** What counts now: [docs/README.md](../../README.md).

# Security

> **Describes what is built today.** Planned changes are in [ROADMAP.md](ROADMAP.md) and come before this
> document; each task updates it. [What counts when](INDEX.md).

**This is the design, not the place to report a problem:** see [how to report one](../../../.github/SECURITY.md).

One user per installation, but it is on the public internet and controls a GPU on the owner's PC. Treat it as
a real target.

The threat model covers the Cloudflare path. The container path gets its own part in task 13.9.

## 1. Threat model

Written for people who install llm-hub for themselves and did not take part in making it. The code is meant to be
public, so nothing here may depend on an attacker not knowing how it works.

### 1.1 What is protected

| What | Threat | Main controls |
|---|---|---|
| Admin account | Guessed or reused password, stolen session | Long password and mandatory TOTP, lockout (§2), `__Host-` cookie, short idle expiry (§3), CSRF checks (§4) |
| API keys | Leak, guessing | 256-bit secrets, only an HMAC stored, revoke and expiry, allowed models, limits per key (§5) |
| Node token | Somebody else plays the PC | Long random secret, constant-time check, every connection in the PC log (§6) |
| The PC | The cloud side makes it do something | Outgoing connection only, a fixed list of commands, no shell, engine not published (§12) |
| Chats, prompts and answers | Read by others | Only for the admin, never logged (§11), no scripts from elsewhere (§8) |
| GPU time | Used up by others | Requests per minute, monthly quota, queue limits, pause |
| Code, workflows and deployment token | Changed code reaches an installation | Pinned actions, read-only CI, deployment by hand from `main` (§13) |

### 1.2 Who could attack

| Who | Has | Tries |
|---|---|---|
| A stranger on the internet | The address, the public code | Log in, use `/v1`, connect as the PC, overload it |
| Somebody with a leaked API key | One key | Use the GPU, reach more than the key allows |
| A web page the owner visits | The owner's browser | Requests in the owner's name (§4) |
| A contributor | A pull request | Hide harmful code, read secrets from CI |
| A supplier | A package, a Docker image or a model that the owner installs | Run code in the build, the browser or on the PC; harmful model output (§9) |
| Somebody inside the cloud account | Cloudflare or GitHub login, or the deployment token | Everything the cloud side can do (§1.3) |
| The owner, by mistake | Everything | Weak setup, a secret in the wrong place, an update that is never installed |

### 1.3 If one part is taken over

What the attacker then can and cannot do, and what the owner does about it.

**An API key**
- Can: ask the models that the key allows, within its limits, and see their names.
- Cannot: read chats, logs or other keys, or change anything. A key works on `/v1` only.
- Stop it: revoke the key on the Apps page. Running answers finish.

**The owner's open session** (a stolen cookie, or an unlocked computer)
- Can: everything in the web app: read chats and logs, download and delete models, pause the PC, and **create API keys,
  which keep working after the session has ended**.
- Cannot: change the password without knowing it, set up another authenticator, or see existing API keys, the node
  token or other secrets.
- Stop it: change the password, which ends every session, also a copy of your own cookie; then look through the Changes
  log and revoke every key you did not create.

**The node token**
- Can: connect in place of the PC, because the newest connection wins. It then receives the prompts, with the earlier
  messages of the chat, and can invent answers.
- Cannot: log in, use `/v1`, or ask for stored chats, logs and keys.
- Notice it: the PC log shows a replaced connection and its address, and the own connector stays disconnected.
- Stop it: set a new token (§6). That also ends the connection that is open.

**The cloud side** (the Cloudflare account, the deployment token, or harmful code in a deployed version)
- Can: read and change everything stored there, read every prompt and answer from then on, and read the secrets from
  inside the Worker. On the PC it can do what the hub can: send prompts, download, delete, load and unload models,
  and so fill the disk and keep the GPU busy. Downloads come only from the places in §12.
- Cannot: send the connector a command that is not in the list. There is none for running a program or for reading or
  writing a file, and an unknown one is only noted in its log. The list is `hubFrames` in `packages/protocol`; a
  test fails when it changes, so that this section is read again.
- Stop it: stop the connector on the PC first, then secure the account. Afterwards replace all secrets (§7), the
  password and all API keys.

**The PC**
- Can: read every prompt sent to it, with the earlier messages of the chat, invent answers, and use the
  node token. What a harmful model writes is only shown as text (§9).
- Cannot: read stored chats, logs, keys or the admin's login. What the connector sends is checked by the hub.
- Stop it: set a new token in the cloud only (§6), so that the PC is locked out. Clean the PC, then give it the new
  token.

**The repository on GitHub**
- Can: change the code and, where the deployment token is, deploy it: then it is the cloud side.
- Cannot: reach installations that deploy from their own copy, until their owners take over the changed version.
- Stop it: delete the deployment token at Cloudflare, then secure the account.

### 1.4 What the owner has to do

No code can do these for the owner:
- **Protect the accounts** at Cloudflare and GitHub with a second factor: they are as powerful as the admin login.
- **Install updates.** An installation does not update itself.
- **Keep the secrets** (§7) and the recovery codes in a password manager, and backups private.
- **One key per program**, with limits and only the models it needs; revoke what is not used.
- **Keep the PC up to date:** system, Docker and graphics driver. Download models only from sources you trust.
- **Look at the logs** after anything unusual: Security for logins, Changes for keys, PC for connections.

### 1.5 What llm-hub does not protect against

- **Cloudflare itself.** The connections are encrypted, but the Worker sees prompts and answers in the clear, and chats
  are stored readable in D1. There is no end-to-end encryption between browser and PC.
- **Malware on the PC,** or other people with access to it.
- **Several users.** There is one admin (ADR-016): whoever logs in sees everything.
- **Wrong or harmful answers.** A model can be wrong, or be led astray by a text it is given. It can only write text:
  llm-hub gives it no tools.
- **A locked door for new browsers.** While somebody guesses passwords, a browser that has never logged in is locked
  out with them. Known browsers and open sessions are not (§2).
- **An overload with very many requests.** The free plan has daily limits; when they are reached, the site stops until
  00:00 UTC. On that plan it costs no money.

## 2. Admin authentication

**Bootstrap.** No sign-up route exists. `pnpm admin:create` prompts for username and password,
hashes the password locally with the same parameters as the Worker, and inserts the row via
`wrangler d1 execute` (local or `--remote`). The account starts with `totp_enabled=0`; the first
login forces TOTP enrollment before any other route works.

As built (task 2.3, `apps/worker/scripts/admin-create.ts` + `src/lib/admin-bootstrap.ts`):
`--local` or `--remote` is required (no default); `--remote` asks to type `yes`. Username: 3–64 of
`A–Z a–z 0–9 . _ -`. Password: 16–1024 code points, typed hidden and twice; an empty password
generates 24 characters from `A–Z a–z 0–9` (unbiased, about 143 bits), printed once. Piped input
(`username` and `password` lines, e.g. from a password manager) is accepted; command-line
arguments are not (shell history). The insert is `INSERT … SELECT … WHERE NOT EXISTS` in a temp
`.sql` file (mode 600, deleted afterwards) with values escaped by one tested function; wrangler is
started with `node` directly, no shell. Afterwards the script reads the admin id back: its own id
means created, another id means an admin already existed (nothing changed).

In the container (task 13.6), `admin-create` asks the same questions with the same code and the same statement, but
writes straight into the database file: no temporary file. Whoever may run commands there can read the database anyway.

**Password hashing — PBKDF2-SHA256.**
- Workers support PBKDF2 natively via WebCrypto but cap iterations at **100,000**, and the Free plan
  allows **10 ms CPU** per request. Argon2/bcrypt are not available natively.
- **Iterations: 15,000** (Phase 0 Spike B, ADR-009 addendum): the highest count that keeps the whole
  login request ≤ ~7 ms CPU (p50 5 ms, max 6 ms measured on a deployed Free-plan Worker).
- Reject hash strings and settings with more than 100,000 iterations in our own code: the deployed
  runtime refuses them, but local `wrangler dev` and Node accept them.
- Store `pbkdf2-sha256$<iter>$<salt>$<hash>` (16-byte random salt, 32-byte output). Verify with the
  stored iteration count; rehash on login if the configured count is higher.
- Compensating controls (because this is below OWASP's PBKDF2 guidance): minimum password length 16,
  `admin:create` offers to generate a random 24-char password for the owner's password manager,
  mandatory TOTP, lockout, and the hash never leaves D1.

**TOTP (RFC 6238).** SHA-1, 6 digits, 30 s step, accept ±1 step. Reject reuse of the last accepted
counter (`totp_last_counter`). Secret: 20 random bytes, stored encrypted with AES-256-GCM using
`TOTP_ENC_KEY` (random 96-bit IV per encryption). 8 single-use recovery codes, stored as SHA-256.

**As built (task 2.2, `src/lib/` + `adapters/crypto.ts`, WebCrypto only).**
- Password hashes: `parsePasswordHash` refuses an unknown prefix, iterations outside 1–100,000 or
  with a leading zero, and a salt/hash of the wrong length. A malformed stored hash **throws** (a
  logged 500): it can only come from a bug or a manual edit, so it is never treated as a wrong
  password. `verifyPassword` returns `{ ok, needsRehash }` (rehash only after a correct password).
- TOTP: codes must be exactly 6 digits; all three steps of the window are computed every time;
  the first fresh match (counter > `totp_last_counter`) is returned and must be stored atomically
  (`AdminRepository.advanceTotpCounter`). Enrollment URL:
  `otpauth://totp/llm-hub:<account>?secret=<base32, no padding>&issuer=llm-hub&algorithm=SHA1&digits=6&period=30`.
  Base32 input is accepted in lowercase, with spaces and without padding.
- AES-GCM: sealed value `iv.ciphertext` (b64url, 12-byte IV, tag included); the key must decode
  from standard base64 to exactly 32 bytes. Imported AES and HMAC keys are cached per key string
  (importing per call would cost CPU).
- `timingSafeEqual` uses Workers' native `crypto.subtle.timingSafeEqual`, and a constant-time XOR
  loop where it is missing (Node, for `scripts/`); only lengths are revealed.

**Lockout.** Count failed `password` and `totp` attempts in `login_attempts`. When a limit is reached: 429
`locked_out` until the oldest counted failure is out of the window.

| Who is counted | Limit | Locks |
|---|---|---|
| One address, or one IPv6 network (/64) | 5 failures in 15 min | everything that checks a password or code |
| All strangers together | 20 wrong passwords in 15 min | password logins of strangers |
| All strangers together | 20 wrong codes in 24 h | codes of strangers, not recovery codes |
| One known browser, at any address | 5 in 15 min, and 20 in 24 h for codes | only this browser |

A **stranger** is every browser that is not known. A browser becomes **known** with a full login: it gets the cookie
`__Host-known-browser` for 180 days. It is not a login, only a place of its own in the counting, so that strangers
cannot lock the owner out. Its value is `<id>.<expiry>.<HMAC>`; the HMAC covers the admin's password hash, so a
password change ends all of them. Nothing about it is stored. A guessed code is right 3 times in a million: 20 a day
leave a chance of about 1 in 16,000 per day, and only to somebody who has the password. Recovery codes (50 bits)
cannot be guessed, so they stay a way in.

Successful login does not clear the counters (prevents interleaving attacks). Every failure is audited.
Use a constant-time comparison and do the password hash even for unknown usernames (no user
enumeration by timing).

**As built (tasks 2.4 and 10.3, `services/auth.ts`, `services/known-browser.ts`, `services/sessions.ts`,
`routes/api/auth.ts`).**
- An attempt is written as failed **before** the password or code is checked, in one statement that also checks the
  limits (`LoginAttemptRepository.begin`), and marked as right afterwards. So attempts at the same moment cannot
  pass a limit together. This runs before any hashing. Requests refused while locked are
  **not** recorded (the lock cannot be extended forever, and refusals cost no D1 write); they still
  appear as 429 in the access log. The limit per address covers login, `totp/verify`,
  `totp/enroll/confirm` and password change. A wrong current password on password change counts as a failure.
- Unknown usernames are verified against a fixed `DUMMY_PASSWORD_HASH` (15,000 iterations), so every
  login runs exactly one PBKDF2. A rehash after login adds a second one, only after the configured
  count was raised.
- Recovery codes: 10 base32 characters shown as `xxxxx-xxxxx` (50 bits each; brute force is bounded
  by the lockout). Stored as SHA-256 of the normalised form (lowercase, dashes and spaces removed);
  marked used by one `UPDATE … WHERE used_at IS NULL RETURNING`, so a code works once. Confirming
  enrollment replaces any earlier set.
- Enrollment: `totp/enroll` stores a new pending secret (replacing an earlier pending one) with
  `totp_enabled=0`; `totp/enroll/confirm` checks a code against it, enables TOTP with that counter,
  and rotates to a full session (D5). Both only while TOTP is off, checked in the same statement, and confirm only
  for the secret that the code was checked against: of two setups at once, the newest one counts.
- Audit actions: `auth.login` (`{ rehashed }`), `auth.login_failed` (`{ userKnown, stage }`; the
  attempted username is never stored, people type passwords there), `auth.totp_verified`,
  `auth.recovery_code_used`, `auth.totp_failed` (`{ method: totp | recovery_code | enroll }`),
  `auth.totp_enroll_started`, `auth.totp_enrolled`, `auth.logout`, `auth.password_changed`
  (`{ revokedSessions }`), `auth.password_change_failed`, `auth.sessions_revoked`
  (`{ revokedSessions }`).

## 3. Sessions

- Token: 32 random bytes, base64url. Stored in D1 only as SHA-256 (`sessions.id_hash`).
- Cookie: `__Host-session=<token>; Path=/; Secure; HttpOnly; SameSite=Strict`. No `Domain`.
- Lifetime: absolute 7 days; idle 24 h; `last_seen_at` refreshed at most every 5 min.
- Two stages: after password `mfa_passed=0` (only `/api/auth/totp/*`, `/api/auth/me`, logout allowed);
  after TOTP a **new** session token is issued with `mfa_passed=1` (session fixation defense). The new session takes the
  place of the old one in one statement: when that one has ended meanwhile, there is no new one (401).
- A password change ends every session, in one batch, and gives this browser a new token. "Sign out other sessions" does
  the same with a check that the session still exists. So a copy of the cookie ends, too. The new token does not live
  longer than the old one. Logout deletes the row.
- **A password change at the same time as something else:** a new hash is stored only in the place of the hash that was
  checked. So a login that renews an old hash (§2) cannot bring back the old password, and the later of two changes gets
  409. A login whose password was checked just before the change can still get a password-only session; without a
  code it opens nothing.
- As built (task 2.4): a password-only session lives **15 min** (absolute); a full one 7 days / 24 h
  idle. Logging in again deletes the browser's earlier session. An expired session is deleted when
  it is next presented; a cookie that is not 43 base64url characters is refused without a lookup.
  The cookie's `Max-Age` is the remaining absolute lifetime.
- As built (task 2.5, `middleware/session-auth.ts`): one middleware loads the session for every
  `/api` request that carries the cookie and enforces the route's level from `API_ACCESS`
  (default `full`): no or dead session → 401 `unauthenticated` (a dead cookie is not cleared: this answer could arrive after the one that
  set a new token, and delete it);
  `mfa_passed=0` on a full route → 401 `mfa_required`.

## 4. CSRF

Same-origin SPA (ADR-003) plus three checks on every mutating `/api` request:
1. `SameSite=Strict` cookie.
2. `Origin` header must equal the Worker's own origin (reject if missing).
3. `Content-Type` must be `application/json` (forces a CORS preflight for cross-origin attempts,
   which the Worker never approves).
No CORS headers are ever sent on `/api/*`.

As built (task 2.5, `middleware/csrf.ts`): checked on `POST/PUT/PATCH/DELETE` under `/api`, login
included, right after the HTTPS check and before the session check, so a refused request costs no
D1 work and is not counted as a login attempt. `Origin` must equal the site's own origin, which the platform tells (`Visit`, ARCH §6): on Cloudflare `new URL(request.url).origin`
exactly (missing and `null` are refused); the media type before any `;` must be
`application/json` (case-insensitive), also on requests without a body. Failure: 403 `forbidden`
("Cross-origin request refused"). Tests assert no `Access-Control-*` header on any `/api`
response, a preflight `OPTIONS` included.

Local dev (D4): the Vite proxy for `/api` uses `changeOrigin` (so `wrangler dev` sees its own URL,
`http://localhost:8787`) and rewrites `Origin: http://localhost:5173`, and only that value, to
`http://localhost:8787`. Any other origin passes through unchanged and is refused; the Worker has
no allowlist.

## 5. API keys

**Format:** `llmh_<keyId>_<secret>`
- `keyId`: 12 chars, Crockford base32, random; public; unique index for lookup.
- `secret`: 32 random bytes, base64url (43 chars).
- Stored: `secret_hmac = HMAC-SHA256(API_KEY_PEPPER, fullKey)`, plus `last4` for display.

**Verification (per request, cheap CPU):** parse format → load row by `key_id` → compute HMAC →
compare with `crypto.subtle.timingSafeEqual` → check `revoked_at`, `expires_at`.
Any failure returns the same 401 `invalid_api_key` (no oracle). Update `last_used_at` at most once per
minute (`waitUntil`).

As built (task 3.3, `lib/api-key.ts`, `services/keys.ts`): the HMAC is b64url and never leaves
`repositories/api-keys.ts`. A stored `allowed_models` that does not parse counts as "nothing allowed",
never as "all models". Revoking a key stops new requests; accepted ones finish, waiting ones too. An app
can be deleted only without an active key (task 9.5); its keys are then `unknown`.

As built (task 3.4, `middleware/apikey-auth.ts`, `services/api-key-auth.ts`): the check covers every
path under `/v1`, before the body is read. Only `Authorization: Bearer` is accepted; a badly formed
key never reaches D1. An unknown `keyId` still goes through the HMAC and the comparison. If D1 fails
the answer is 503 `storage_unavailable`, never 401. The reason for a refusal is only logged:
`apikey.auth_failed` with `missing`, `malformed`, `unknown`, `wrong_secret`, `revoked` or
`expired`, and the public `keyId` when the key was well formed.

Audit events (`target_type` `app` or `api_key`): `app.create`, `app.update` `{ fields }`, `app.delete`
`{ name, keys }` (`app.archive` in rows from version 1), `key.create` `{ appId, keyId }`, `key.update` `{ keyId, fields }`, `key.revoke`
`{ keyId }`. `fields` lists the changed field names, never their values.

Keys are shown once at creation. The SPA must not store them (no localStorage).
`/v1` sends **no CORS headers**: keys are for server-side use, never in browser code.

## 6. Node token

- `NODE_TOKEN`: 32+ random bytes, set with `wrangler secret put NODE_TOKEN`, and in the connector's
  `.env` on the PC (file mode 600, never committed).
- Compared in the Worker by hashing both sides with SHA-256 and using `crypto.subtle.timingSafeEqual`.
  The Worker does not forward the header to NodeHub. Failed attempts are logged as
  `node.auth_failed` with a reason (`missing_or_malformed` / `mismatch`), never the value.
- The env schema requires at least 32 characters; without the secret the Worker fails closed
  (500 on `/api`, `/v1`, `/node`, `/health`; the SPA pages still load).
- Every connector connect/replace/disconnect is written to `audit_log` by NodeHub
  (`node.connected` with the connector's IP, `node.replaced`, `node.disconnected`; DATA_MODEL
  §Audit). A failed audit write is logged (`audit.write_failed`) and never affects the socket.
  Failed node logins, version mismatches and hello timeouts stay log lines only, so failed
  connects cannot be turned into D1 writes.
  Only 5 connections per minute are written, each with its end; the rest are only in the Worker's log. So a client
  that connects again and again cannot use up the daily writes of the database.
- Rotation: set a new secret, update the PC `.env`, start the connector again with `up -d connector` (LOCAL_NODE §2).
- **A new token ends the open connection (task 10.3).** The Worker gives NodeHub the SHA-256 of the token that it has
  checked, never the token, and replaces such a header of the client. NodeHub keeps it with the socket. A new secret
  starts NodeHub again, usually within about 5 minutes; it then compares, and closes a connection that was made with
  another token with 4401. This happens when NodeHub starts, not while it runs. One that was accepted before this was
  built has no hash: it is closed with 1000 and connects again.

## 7. Secrets

| Secret | Where | Generate |
|---|---|---|
| `NODE_TOKEN` | Worker secret + PC `.env` | `openssl rand -base64 48` |
| `API_KEY_PEPPER` | Worker secret + local `.dev.vars` (32 bytes, standard base64) | `openssl rand -base64 32` — rotating it invalidates all keys; required by the env schema since 3.3 (without it the Worker fails closed like `NODE_TOKEN`) |
| `TOTP_ENC_KEY` | Worker secret + local `.dev.vars` (32 bytes, standard base64) | `openssl rand -base64 32` — rotating requires re-enrolling TOTP, and ends all known browsers; required by the env schema since 2.4 (without it the Worker fails closed like `NODE_TOKEN`) |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions secret | Cloudflare dashboard (ARCH §8): may only edit this Worker and D1; expires after a year. Suspected leak: delete it there, then make a new one |

Local dev uses `apps/worker/.dev.vars` (git-ignored). Keep a copy of production secrets in the
owner's password manager. Validate presence/format of all secrets at startup with zod; fail closed.

## 8. HTTP security headers

SPA (via `_headers` file in the assets directory) and Worker responses:
```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none';
  base-uri 'none'; form-action 'self'; object-src 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
Strict-Transport-Security: max-age=31536000
Cache-Control: no-store            (on /api and /v1 responses)
```
No third-party scripts, fonts or analytics in the SPA.

**HTTPS only for credentials (D13).** `*.workers.dev` also answers plain `http://`, and Cloudflare's
"Always Use HTTPS" setting needs a custom domain. So the Worker refuses `http://` itself on `/api`,
`/v1` and `/node` with 403 `https_required`, and does not redirect: by the time a client follows a
redirect, its API key, session cookie or node token has already crossed the network in the clear,
and a refusal makes the mistake visible on the first call. A request counts as plain http when
its URL scheme is `http:` **or** Cloudflare's `CF-Visitor` header says `"scheme":"http"` (either
signal is enough; a header that does not parse is ignored). Local hosts (`localhost`, `127.0.0.1`,
`[::1]`, and `host.docker.internal` for the connector in Docker) are exempt for `wrangler dev`;
Cloudflare routes by host name, so a production request never carries one of them. The Cloudflare adapter decides
this (`adapters/cloudflare-visit.ts`), and also gives the visitor's address: the checks themselves read no header of Cloudflare,
which on another platform the visitor could have written. Pages and `/health` carry no credentials and are left alone;
browsers reach them over https (HSTS above, and `.dev` is HTTPS-only in browsers). The connector
refuses a `ws://` `HUB_URL` unless the host is local (LOCAL_NODE §2).

**In the container** (task 13.5, ARCH §9, `apps/server/src/visit.ts`) one setting, `PUBLIC_URL`, is the site's own origin for the CSRF
check, whatever name the proxy uses inside. With `https` there must be **exactly one** proxy, the installation's own:
- The visitor's address is the **last** entry of `X-Forwarded-For`, the one that the proxy wrote. What stands before it, and
  `cf-connecting-ip`, the visitor can invent. If it is missing or no address, failed logins count for "unknown".
- A request counts as https only when the last `X-Forwarded-Proto` says so. Without the header the API refuses it.
- **Nobody but the proxy may reach the server's port.** Whoever does can invent an address for each guess and get around the
  lockout. So the server listens on `127.0.0.1` unless `HOST` says something else.
- With a second proxy in front, such as a cloud's load balancer, all visitors have that one's address and share one lockout.

**The proxy** (task 13.8, `infra/server/`) is Caddy:
- It drops what a visitor claims in `X-Forwarded-*` and writes the address itself. So its settings have no `trusted_proxies`.
- The app publishes no port and is in an internal network with Caddy only.
- **IPv4 only.** Docker gives all visitors who come over IPv6 the address of its own gateway: they would share one lockout, and one
  attacker could keep the owner out. So the ports are bound to `0.0.0.0`, and the domain must have no `AAAA` record.
- Plain `http://` is redirected for pages. On `/api`, `/v1` and `/node` the app refuses it with `https_required`, as above.
- Its settings cannot be changed while it runs (`admin off`).

With `PUBLIC_URL=http://localhost…` neither header counts, and only requests to a local host name are accepted.

## 9. Untrusted model output

Model output is untrusted text. Render with react-markdown **without** `rehype-raw` (no HTML),
links get `rel="noopener noreferrer nofollow"` and `target="_blank"`, images from markdown are not
loaded (render as links). Never `eval` or inject output into HTML.

As built: `apps/web/src/components/markdown.tsx` is the only place that renders model output, reasoning
aside, which is shown as plain text. Links other than `http(s)`, `mailto` and similar become plain
text. An answer that cannot be formatted (thousands of nested quotes) is shown as it was written, and the rest of the
chat stays usable. `test/markdown.test.tsx` covers HTML, images, unsafe links and that.

## 10. Input limits

`/v1` body ≤ 1 MB, ≤ 200 messages; `/api` bodies ≤ 16 KB, chat messages ≤ 256 KB; chat message ≤ 32,000 chars; names ≤ 64;
descriptions ≤ 500. Enforce before parsing large bodies (check `Content-Length`, then stream-limit).

As built (`lib/read-text.ts`, for `/v1` and `/api`): reading stops at the limit, also when no `Content-Length` was sent.
`/api` limits are in characters, so it reads at most three bytes for each.

An answer from the PC ends at 1 MB, thinking included: the hub cancels it and the request fails (`engine_error`). The
largest context gives about half of that.

## 11. Logging and privacy

- Structured logs contain: requestId, route, status, latency, error code, keyId (public id only).
- Never log: passwords, TOTP codes, recovery codes, session tokens, API keys/secrets, node token,
  prompts, completions, chat content.
- Cloudflare logs the address of every request, so no user text goes into a URL (chat search is a POST).
- Failed database queries are logged without their bound values: Drizzle puts them in the error
  message, and they can be hashes or user text. Log errors through `errorText` (`log.ts`), never
  `error.message`.
- Engine error messages are truncated and stripped of file paths before reaching API clients.
- **Checked by the tests (task 7.1).** A setup file (`test/log-guard.ts`) in the Worker and in the
  connector looks at every log line of every test, NodeHub's included, and fails the test when one holds
  a secret of the tests, something shaped like an API key, session token, TOTP secret, login or recovery
  code, or private text. Private text is recognised by a marker, so **new tests write prompts, answers,
  titles, instructions and searches as `…-TEXT`** (`PROMPT-TEXT`). The rules are in
  `packages/protocol/test/log-leaks.ts`. The failure names the line and the kind, not the value.
  `console` is forbidden outside `apps/worker/src/log.ts` (lint rule `no-console`).
- Limit: the guard sees only lines that a test causes. The rare ones that none does (failed answers
  between Worker and hub, socket errors) were read by hand: codes, ids and runtime messages only.

## 12. The PC side

- Ollama runs in Docker on an internal compose network; port 11434 is **not** published to the host
  (or only to `127.0.0.1` when debugging).
- The connector container runs as a non-root user, read-only root filesystem, no extra capabilities,
  GPU access only for `nvidia-smi`.
- The Ollama container runs as root, as its image is made, but without any of root's special rights (`cap_drop: [ALL]`,
  `no-new-privileges`). A model still runs on the graphics card with all its layers, at the same speed.
- **Images are pinned by digest** in `docker-compose.yml` and the `Dockerfile`: a tag can be moved to other content, a
  digest cannot. `connector/test/docker.test.ts` checks this and the rights of the containers.
- **Downloads only from known places (task 10.3).** Ollama reads the first of three parts of a model name as the address
  of a server, so a name alone could make the PC ask any server, also one in the home network. The connector
  (`ops/sources.ts`) lets through names without a host (Ollama's library), `registry.ollama.ai`, `ollama.com`, `hf.co` and
  `huggingface.co`. Others are added on the PC, with `MODEL_SOURCES` (LOCAL_NODE §2): the cloud side cannot change the
  list. Models that are already there keep working.
- **What the cloud side can start at once is limited:** 16 requests, 20 waiting model operations, 5 unloads of
  everything, 131,072 tokens of context or answer; more is refused with `QUEUE_FULL`, or closes the connection. A report
  that the hub asks for is sent at most every 5 s.
- **The history on the PC (task 12.1)** is not encrypted and holds no private text, but it shows when which model was used.
  Whoever can use Docker on the PC can read it. The cloud side cannot: no command reads it.
- **The local server (tasks 12.2 and 12.3)** has a page for this PC, and gives it the numbers of API §5. It is on by default.
  It only reads, and there is no login, so these checks (`local/guard.ts`) decide:
  - **Other websites:** a page in the browser can send requests to any port of its PC. A request with an `Origin` other than
    the server's own, or with `Sec-Fetch-Site` other than `same-origin` or `none`, gets 403; other ports of this PC count as
    other websites. There are no CORS headers, and `Cross-Origin-Resource-Policy: same-origin` keeps the browser from
    handing out an answer. A link on another website may open the page (`/`, as a document in a tab of its own): it holds no
    numbers, and asks for them itself.
  - **A foreign name that points at this PC** (DNS rebinding): `Host` must be a local name with the right port, exactly once.
    Node itself accepts two of them, or none with HTTP/1.0.
  - **Other devices:** the port is bound to `127.0.0.1` of the PC. In Docker the service `local-page` does that and passes the
    bytes on; only inside the network of Compose does the connector listen on all addresses. A test and CI check that
    no service publishes a port without `127.0.0.1`. Docker on Linux needs to be 28.3.3 or newer for that (LOCAL_NODE §2).
  - **Names from outside:** model names and error codes become text nodes or attribute values, never HTML (`page/dom.ts`),
    and the CSP allows only the script and requests of this server.
  - **Too much:** 8 viewers, 32 connections, 10 s to send a request.
  - The headers of §8, without `Strict-Transport-Security`: there is no https here.
  - **What remains:** every program and user of this PC can read the numbers, and so can another container in the same Docker
    network. A website may find out that something answers on the port, but not what.
- The connector implements only the frame types in CONNECTOR_PROTOCOL.md. It never executes shell
  commands from frames; model names are validated against `^[a-zA-Z0-9._:/-]{1,128}$` before use.

**The machine of the container path** (task 13.8, CONTAINER.md): both containers are read-only, without special rights
(`cap_drop: [ALL]`, `no-new-privileges`) and pinned by digest. The app is not root and can write only to its two volumes. Caddy
runs as root, as its image is made, with a single right: to open ports below 1024. Whoever can use Docker on that machine can read
everything: database, secrets and the certificate's key. Updates of Linux and Docker are the owner's job.

## 13. Dependencies and CI

- Lockfile committed; `pnpm audit --prod` in CI (non-blocking warnings, blocking on high/critical).
- Dependabot **alerts** on GitHub, without automatic pull requests: CI checks only when something is
  pushed. In a private copy, the owner turns them on: repository → Settings → Advanced Security → Dependabot alerts.
- Docker images, actions and packages stay at their version until somebody updates them for a release (BACKLOG D35). So a
  fix in a base image reaches an installation only with a new version of llm-hub.
- Known and accepted (2026-12-21): `pnpm audit` with development tools reports one *moderate* finding,
  an old `esbuild` inside `drizzle-kit` (GHSA-67mh-4wv8-2f99). It is about esbuild's development
  server, which drizzle-kit does not start, and it is not part of what is deployed.
- Known and accepted (2026-12-23): **llm-hub does not say that a new version exists.** An owner who never looks misses a
  security fix. A notice needs releases to compare with (task 14.3) and a decision about asking an outside server; it is
  part of task 14.5. Until then, §1.4 tells the owner to look for updates.
- **No ids of a database or an account, no real addresses and no e-mail addresses in any file** (task 10.4).
  `worker/contract/no-settings.test.ts` looks for them in every run of CI, and names the place, not the value.
- No secrets in CI except `CLOUDFLARE_API_TOKEN`, for the Worker `llm-hub` and D1 only. In `deploy.yml` just
  the two steps that talk to Cloudflare get it: not the installation, the tests or the build, where code of
  other packages runs. It also uses no cache that other runs could fill. The workflow starts only by hand, on `main`, and
  only in a private repository: its log shows the address of the site.
- **Taking over a new version** (`update.yml`, ADR-023): starts only by hand, never deploys and never gets the Cloudflare
  token. Its jobs that may write to the private copy run only git and GitHub's API; the job that runs the new code may only
  read. It stops when files in `.github/workflows` have changed. **Deploying runs the new code with the token**, so the
  owner reads the summary first. `worker/contract/workflows.test.ts` runs the scripts of both workflows.

## 14. Security checklist per release

All items are tests or steps of CI, so a green run on `main` means that they hold. State at the
end of version 1 (task 7.1): all green; the rows about lockout, copied cookies, the node token, bodies, the quota and the PC are from task 10.3. Items 1–5 were also broken on purpose, 20 times in all, and a test failed each time.

| | Item | Proven by |
|---|---|---|
| [x] | All `/api` routes covered by session middleware tests (except the public/mfa-pending ones listed in API.md) | `worker/test/api-access.test.ts`: reads the route table, so new routes are included |
| [x] | CSRF: wrong Origin, missing Origin, form content type → rejected | `worker/test/csrf.test.ts` |
| [x] | Lockout per address, IPv6 network and for all strangers; a known browser stays free; no extra guesses at the same moment | `worker/test/auth-service.test.ts`, `auth-routes.test.ts`, `db.test.ts`, `worker/contract/attacks.test.ts` |
| [x] | A new node token ends the open connection; a false PC cannot write without end or fill the log | `worker/test/node.test.ts`, `node-audit.test.ts`, `inference.test.ts`, `worker/contract/attacks.test.ts` |
| [x] | A client that does not read its answer cannot fill the hub's memory (ARCH §3) | `worker/test/unread.test.ts` |
| [x] | Container: visitors cannot invent their address or https, wrong settings are named without values, pages never show other files | `server/test/server.test.ts`, `settings.test.ts`, `pages.test.ts`, `main.test.ts` |
| [x] | Bodies are not read further than their limit | `worker/test/read-text.test.ts`, `worker/contract/attacks.test.ts` |
| [x] | Leaving before the end of an answer uses the monthly quota | `worker/test/usage.test.ts`, `worker/contract/attacks.test.ts` |
| [x] | A busy API key does not keep another one out; the quota is exceeded at most as far as ARCHITECTURE §3 says | `worker/contract/attacks.test.ts`, `worker/test/inference.test.ts`, `usage.test.ts` |
| [x] | A copied cookie ends with a password change and with "Sign out other sessions" | `worker/test/auth-routes.test.ts` |
| [x] | A login at the same time as a password change keeps neither the old password nor a full session | `worker/test/auth-service.test.ts`, `db.test.ts` |
| [x] | API keys: wrong secret, revoked, expired, deleted app, malformed → identical 401 | `worker/test/apikey-auth.test.ts` |
| [x] | No secret or content appears in logs | `test/log-guard.ts` in the Worker and the connector (§11) |
| [x] | Headers present on SPA and API responses | `web/test/headers.test.ts`, `worker/test/http-surface.test.ts` |
| [x] | The commands for the PC are the ones that §1.3 was written for | `protocol/test/frames.test.ts` |
| [x] | The PC downloads only from known places, and takes a limited number of tasks | `connector/test/sources.test.ts`, `ops-queue.test.ts`, `runner.test.ts`, `metrics.test.ts`, `unload.test.ts` |
| [x] | Images are pinned by digest, containers have no special rights | `connector/test/docker.test.ts` |
| [x] | Container: only Caddy can be reached, it believes no invented address, and answers stop when the client leaves; the app is not root and has no special rights | `server/test/docker.test.ts`, `server/test/image/image.test.ts` (job `container` of `ci.yml`) |
| [x] | The history on the PC holds no private text, and trouble with its file never stops an answer | `connector/test/history.test.ts` |
| [x] | The local server answers only this PC and its own page, only reads, and shows no private text | `connector/test/local.test.ts` |
| [x] | Every port of the containers is open to this PC only | `connector/test/docker.test.ts`, the step "Check node compose file" of `ci.yml` |
| [x] | No settings of an installation in the repository | `worker/contract/no-settings.test.ts` |
| [x] | Deploy and Update run only in a private copy; new code is checked without rights and without the token | `worker/contract/workflows.test.ts` |
| [x] | `pnpm audit` clean of high/critical | last step of `.github/workflows/ci.yml` (§13) |

After a deployment, `pnpm check:live <URL>` checks the headers of §8, that `/api` and `/v1` are closed, and
that plain `http://` is refused. The deploy workflow runs it by itself.
