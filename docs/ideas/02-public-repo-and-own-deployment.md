# 02 — Public product repository, own deployment apart from it

**Status:** accepted 2026-12-23, [tasks 10.4–10.7](../ROADMAP.md) · **Added:** 2026-12-22 · **Effort:** small

## The idea

The repository becomes the product and is made public. An installation is deployed from a
separate copy of it. The original wish was to use a fork for that copy.

## Why it is needed

- Other people can only use the product if they can see and copy it.
- Settings of one installation (addresses, database, tokens) do not belong in the product.
- A copy that is hard to update is hard for everybody, so updating has to be tried.

## Feasibility

Feasible, but **a GitHub fork does not fit**:

- A fork of a public repository is always public
  ([GitHub documentation](https://docs.github.com/en/pull-requests/reference/forks)).
- As far as known, an account cannot fork its own repository into itself. Not confirmed in the documentation.

Instead: a **separate private repository** that has the public one as its `upstream` remote, and gets new
versions by merging from it. Another option is to deploy from the public repository itself, with all settings
in GitHub's secrets and variables.

What stands between the repository and publishing it:

| Point | State |
|---|---|
| Real secrets in the Git history | None found by a pattern search |
| Licence | **Missing.** Without one, others have no clear right to use the code |
| Author's email address | In every commit. It becomes public, unless the history is rewritten or starts new |
| `database_id` in `apps/worker/wrangler.jsonc` | Belongs to one installation. Not a secret, but every other user has to replace it, and every update can conflict with it |
| Screenshots in `docs/images` | All four looked at: nothing private in them |
| Deploy workflow | ARCHITECTURE §8 asks for an environment with a required reviewer once the repository is public |
| Documentation | Not written for a stranger |

## Expected development path

1. Choose the licence, and decide what happens to the email address in the history.
2. Move everything that belongs to one installation out of the committed files.
3. Do the first part of the [security audit](04-security-audit.md), and search the history again.
4. Rewrite the documentation for a reader who does not know the project. Add how to report a security
   problem and how to contribute.
5. Publish; create the private repository; deploy from it; write down how to take over a new version.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions). The way that was chosen in the end: ADR-023.

- Which licence? MIT and Apache-2.0 allow almost everything; AGPL-3.0 asks those who offer a changed version
  over a network to publish their changes.
- Keep the Git history, or start the public repository with a single commit?
- Final name: "llm-hub" is a working name (CLAUDE.md).
- Are numbered releases with a changelog wanted?
