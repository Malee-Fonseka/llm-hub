# Reporting a security problem

**Please do not open an issue for it.** Everybody could read it before there is a fix.

1. On GitHub, open the **Security** tab of this repository.
2. Choose **Report a vulnerability**. Only the people who look after llm-hub can read what you write there.

If the button is missing, open an issue that says only that you want to report a security problem, without any details.

**What helps:** what an attacker can do and what they need for it, the steps to see it, and the version
(`git rev-parse --short HEAD`). Please try things only on your own installation, never on somebody else's.

**Never send** real tokens, API keys, `.env` or `.dev.vars` files, backups or chats, not even in a private report.

llm-hub is looked after in spare time. There is no fixed time for an answer and no reward, but security comes before
everything else. When there is a fix, it is published together with a description, and with your name if you like.

## Which version gets fixes

Only the newest state of the `main` branch of the public repository. An installation does not update itself:
[how to update](../docs/guides/operate.md#update).

## How llm-hub protects itself

[docs/reference/security.md](../docs/reference/security.md) describes the design: what is protected against whom, and what is not. Things that
it names as known and accepted do not need a report, unless you found a way to do more with them.
