# Contributing

Thank you for looking at llm-hub. It is a small project that is looked after in spare time: every report is read, but
nobody can promise when there is an answer.

**A security problem?** Not here: see [how to report one privately](.github/SECURITY.md).

## Questions, mistakes and ideas

Open an issue.

- **For a mistake,** write what you did, what happened and what you expected, the version (`git rev-parse --short HEAD`), and
  your system: Windows or Linux, and the graphics card if it is about the PC.
- **Never post** a token, an API key, the address of your site, your `.env` or `.dev.vars` file, a backup, or your chats. The
  connector's log contains none of these except the address; look at it before you post it.
- **For an idea,** look at the [roadmap](docs/ROADMAP.md) first: it may be planned already.

**On purpose, llm-hub does not do this:** several users in one installation, several PCs, agents and tools, document
search, images, a mobile app, billing. The [decisions](docs/explanation/decisions.md) say why.

## Changing something

**Please open an issue before a larger change.** It would be a pity to write something that does not fit. For a small fix
or a better sentence, a pull request is enough.

1. Get it running: [getting started](docs/tutorial/getting-started.md). No Cloudflare account and no graphics card are
   needed: the tests use a stand-in for the PC and for Ollama.
2. Read what concerns your change. [docs/README.md](docs/README.md) says which document answers what. The code standards
   are in [CLAUDE.md](CLAUDE.md): it is written for an AI assistant that works on this project, but "Code standards" and
   "Testing rules" count for everybody.
3. Every change has a test. A fix has one that failed before.
4. When an endpoint, a table, a message or a command changes, its document changes with it.
5. These have to pass; GitHub runs them for your pull request, too:

   ```shell
   pnpm typecheck
   pnpm lint
   pnpm test
   ```

   `pnpm format` repairs the formatting.

6. Commit messages look like `fix(connector): …` or `feat(web): …`
   ([Conventional Commits](https://www.conventionalcommits.org)).

A new package needs a reason, and a licence that fits with MIT. Nothing may belong to one installation: use
`<account>` and `example.com`. A test looks for real addresses and ids.

What you contribute is published under the [MIT licence](LICENSE), like the rest. If a tool or an AI assistant wrote a part
of it, that is fine, as long as you understand it and have tried it.
