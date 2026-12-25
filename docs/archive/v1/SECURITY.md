> **ARCHIVED: version 1** (phases 0–7, finished 2026-12-21). A frozen copy, kept for history. **Do not follow it
> and do not update it.** What counts now: [docs/README.md](../../README.md).

# Security

A system for one user, but it is on the public internet and controls a GPU on the owner's PC. Treat it as
a real target.

## 1. Threat model (short)

| Asset | Threat | Main controls |
|---|---|---|
| Admin account | Password guessing, credential stuffing, session theft | Long password + mandatory TOTP, lockout, `__Host-` cookie, short idle expiry |
| API keys | Leakage, brute force | 256-bit secrets, HMAC at rest, revoke/expiry, per-key allowlist, RPM + quota |
| Node token | Rogue connector impersonating the PC | Long random secret, constant-time check, single-connector replacement logged in audit |
| The PC | Remote code/abuse via the engine | Ollama never exposed; connector only executes a fixed set of frame types; no shell/exec |
| Chat history | Data exposure | Admin-only access; never logged; no third-party scripts in the SPA |
| GPU time | Abuse by a leaked key | Rate limit, quota, queue limits, pause switch, revoke |

Out of scope: protection against Cloudflare itself, or against malware already on the PC.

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

**Lockout.** Count failed `password` and `totp` attempts in `login_attempts`:
- per IP: 5 failures in 15 min → 15 min lockout (429 `locked_out`);
- global (any IP): 20 failures in 15 min → 15 min lockout of password logins.
Successful login does not clear the counters (prevents interleaving attacks). Every failure is audited.
Use a constant-time comparison and do the password hash even for unknown usernames (no user
enumeration by timing).

**As built (task 2.4, `services/auth.ts`, `services/sessions.ts`, `routes/api/auth.ts`).**
- The lockout check runs **before** any hashing and the lookup; `Retry-After` is the time until the
  oldest counted failure leaves the 15-min window (sliding). Requests refused while locked are
  **not** recorded (the lock cannot be extended forever, and refusals cost no D1 write); they still
  appear as 429 in the access log. The per-IP lock covers login, `totp/verify`,
  `totp/enroll/confirm` and password change; the global lock counts `password`-stage failures and
  blocks password logins only. A wrong current password on password change counts as a failure.
- Unknown usernames are verified against a fixed `DUMMY_PASSWORD_HASH` (15,000 iterations), so every
  login runs exactly one PBKDF2. A rehash after login adds a second one, only after the configured
  count was raised.
- Recovery codes: 10 base32 characters shown as `xxxxx-xxxxx` (50 bits each; brute force is bounded
  by the lockout). Stored as SHA-256 of the normalised form (lowercase, dashes and spaces removed);
  marked used by one `UPDATE … WHERE used_at IS NULL RETURNING`, so a code works once. Confirming
  enrollment replaces any earlier set.
- Enrollment: `totp/enroll` stores a new pending secret (replacing an earlier pending one) with
  `totp_enabled=0`; `totp/enroll/confirm` checks a code against it, enables TOTP with that counter,
  and rotates to a full session (D5).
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
  after TOTP a **new** session token is issued with `mfa_passed=1` (session fixation defense).
- Password change revokes all other sessions. Logout deletes the row.
- As built (task 2.4): a password-only session lives **15 min** (absolute); a full one 7 days / 24 h
  idle. Logging in again deletes the browser's earlier session. An expired session is deleted when
  it is next presented; a cookie that is not 43 base64url characters is refused without a lookup.
  The cookie's `Max-Age` is the remaining absolute lifetime.
- As built (task 2.5, `middleware/session-auth.ts`): one middleware loads the session for every
  `/api` request that carries the cookie and enforces the route's level from `API_ACCESS`
  (default `full`): no or dead session → 401 `unauthenticated` (a dead cookie is cleared);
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
D1 work and is not counted as a login attempt. `Origin` must equal `new URL(request.url).origin`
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
compare with `crypto.subtle.timingSafeEqual` → check `revoked_at`, `expires_at`, app not archived.
Any failure returns the same 401 `invalid_api_key` (no oracle). Update `last_used_at` at most once per
minute (`waitUntil`).

As built (task 3.3, `lib/api-key.ts`, `services/keys.ts`): the HMAC is b64url and never leaves
`repositories/api-keys.ts`. A stored `allowed_models` that does not parse counts as "nothing allowed",
never as "all models". Revoking a key or archiving its app stops new requests; running ones finish.

As built (task 3.4, `middleware/apikey-auth.ts`, `services/api-key-auth.ts`): the check covers every
path under `/v1`, before the body is read. Only `Authorization: Bearer` is accepted; a badly formed
key never reaches D1. An unknown `keyId` still goes through the HMAC and the comparison. If D1 fails
the answer is 503 `storage_unavailable`, never 401. The reason for a refusal is only logged:
`apikey.auth_failed` with `missing`, `malformed`, `unknown`, `wrong_secret`, `revoked`, `expired` or
`app_archived`, and the public `keyId` when the key was well formed.

Audit events (`target_type` `app` or `api_key`): `app.create`, `app.update` `{ fields }`, `app.archive`
`{ keysRevoked }`, `key.create` `{ appId, keyId }`, `key.update` `{ keyId, fields }`, `key.revoke`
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
- Rotation: set a new secret, update the PC `.env`, restart the connector.

## 7. Secrets

| Secret | Where | Generate |
|---|---|---|
| `NODE_TOKEN` | Worker secret + PC `.env` | `openssl rand -base64 48` |
| `API_KEY_PEPPER` | Worker secret + local `.dev.vars` (32 bytes, standard base64) | `openssl rand -base64 32` — rotating it invalidates all keys; required by the env schema since 3.3 (without it the Worker fails closed like `NODE_TOKEN`) |
| `TOTP_ENC_KEY` | Worker secret + local `.dev.vars` (32 bytes, standard base64) | `openssl rand -base64 32` — rotating requires re-enrolling TOTP; required by the env schema since 2.4 (without it the Worker fails closed like `NODE_TOKEN`) |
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
Cloudflare routes by host name, so a production request never carries one of them. Pages and `/health` carry no credentials and are left alone;
browsers reach them over https (HSTS above, and `.dev` is HTTPS-only in browsers). The connector
refuses a `ws://` `HUB_URL` unless the host is local (LOCAL_NODE §2).

## 9. Untrusted model output

Model output is untrusted text. Render with react-markdown **without** `rehype-raw` (no HTML),
links get `rel="noopener noreferrer nofollow"` and `target="_blank"`, images from markdown are not
loaded (render as links). Never `eval` or inject output into HTML.

As built: `apps/web/src/components/markdown.tsx` is the only place that renders model output, reasoning
aside, which is shown as plain text. Links other than `http(s)`, `mailto` and similar become plain
text. `test/markdown.test.tsx` covers HTML, images and unsafe links.

## 10. Input limits

`/v1` body ≤ 1 MB, ≤ 200 messages; `/api` bodies ≤ 16 KB, chat messages ≤ 256 KB; chat message ≤ 32,000 chars; names ≤ 64;
descriptions ≤ 500. Enforce before parsing large bodies (check `Content-Length`, then stream-limit).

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
- The connector implements only the frame types in CONNECTOR_PROTOCOL.md. It never executes shell
  commands from frames; model names are validated against `^[a-zA-Z0-9._:/-]{1,128}$` before use.

## 13. Dependencies and CI

- Lockfile committed; `pnpm audit --prod` in CI (non-blocking warnings, blocking on high/critical).
- Dependabot **alerts** on GitHub, without automatic pull requests: CI checks only when something is
  pushed. To turn on by the owner: repository → Settings → Advanced Security → Dependabot alerts.
- Known and accepted (2026-12-21): `pnpm audit` with development tools reports one *moderate* finding,
  an old `esbuild` inside `drizzle-kit` (GHSA-67mh-4wv8-2f99). It is about esbuild's development
  server, which drizzle-kit does not start, and it is not part of what is deployed.
- No secrets in CI except `CLOUDFLARE_API_TOKEN`, for the Worker `llm-hub` and D1 only. In `deploy.yml` just
  the two steps that talk to Cloudflare get it: not the installation, the tests or the build, where code of
  other packages runs. The workflow starts only by hand, on `main`.

## 14. Security checklist per release

All items are tests or steps of CI, so a green run on `main` means that they hold. State on 2026-12-21
(task 7.1): all green. Items 1–5 were also broken on purpose, 20 times in all, and a test failed each time.

| | Item | Proven by |
|---|---|---|
| [x] | All `/api` routes covered by session middleware tests (except the public/mfa-pending ones listed in API.md) | `worker/test/api-access.test.ts`: reads the route table, so new routes are included |
| [x] | CSRF: wrong Origin, missing Origin, form content type → rejected | `worker/test/csrf.test.ts` |
| [x] | Lockout per IP and global | `worker/test/auth-service.test.ts`, `auth-routes.test.ts` |
| [x] | API keys: wrong secret, revoked, expired, archived app, malformed → identical 401 | `worker/test/apikey-auth.test.ts` |
| [x] | No secret or content appears in logs | `test/log-guard.ts` in the Worker and the connector (§11) |
| [x] | Headers present on SPA and API responses | `web/test/headers.test.ts`, `worker/test/http-surface.test.ts` |
| [x] | `pnpm audit` clean of high/critical | last step of `.github/workflows/ci.yml` (§13) |

After a deployment, `pnpm check:live <URL>` checks the headers of §8, that `/api` and `/v1` are closed, and
that plain `http://` is refused. The deploy workflow runs it by itself.
