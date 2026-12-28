# 07 — Local live dashboard

**Status:** accepted 2026-12-23, [phase 12](../ROADMAP.md) · **Added:** 2026-12-22 · **Effort:** medium

## The idea

A dashboard on the PC itself that shows what is happening right now, in addition to the dashboard in the cloud
or instead of it. Most useful with the Cloudflare path.

## Why it is needed

- The cloud dashboard is not live: the PC reports every 30 seconds, and the page asks every 10 seconds. More
  often would use more of Cloudflare's free limits.
- It also works when the internet or the cloud is down, which is when one wants to know what is wrong.
- The PC is often used for other work, too: seeing at once what uses the graphics card is useful.
- The charts for tokens by model, time to first token and GPU history are to move here from the cloud
  dashboard ([08](08-simplify-the-web-app.md), added 2026-12-23).

## Feasibility

Feasible, in two versions that do not exclude each other:

| | A. Status page of the connector | B. Whole app at home |
|---|---|---|
| What | A small page served by the connector, reachable only from the PC | The container of [03](03-deploy-on-major-clouds.md) runs on the PC |
| Shows | Graphics card, loaded models, running requests, connection to the cloud, last errors; updated every second | Everything the cloud dashboard shows |
| Missing | Application names, API keys, and the queue: they live in the cloud | Access from outside, unless it is set up separately |
| Effort | Medium | Little, once 03 exists |
| Together with the cloud | Yes | It would have its own database. Keeping two in step is not advisable |

**History (from idea 08).** The connector sees the model, token counts and times of every request, and reads the
graphics card. It keeps none of it today, so version A needs a small file or database on the PC, with an end
date for old data. It must hold numbers only, never prompts or answers. The history starts empty.

First impression: A for people who use the cloud path, B for people who want no cloud at all.

**Security.** A page on `localhost` is not safe by itself: any website open in the browser can try to reach it.
The page needs a check of the address it is called with, must not show prompts or answers, and should first
only show things and change nothing. The connector publishes no port today (LOCAL_NODE §2), so this is a new
opening, on `127.0.0.1` only.

## Expected development path

1. Decide what the page shows, and that it stays read-only at first.
2. The connector reads the live values every second only while somebody is looking at the page. The history needs
   a reading every 30 seconds at most, which it takes already.
3. A small page with live updates, and the port on `127.0.0.1` in the Compose file.
4. Store the history, and add the three charts.
5. Tests for the address check and that no private text appears; add it to SECURITY §12.
6. Later, if wanted: a pause button. The pause is kept in the hub, so this needs a protocol change.

## Open questions

Answers and defaults: [BACKLOG §2](../archive/v2-dev/BACKLOG.md#2-decisions).

- Does the page need a login, or is "only from this PC" enough?
- Should it reuse the web app's components, or stay one small file?
- Is it on by default?
- Should the cloud dashboard also become more live while it is open?
