import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requestLogs } from "../src/db/schema.js";
import { runLoad } from "../scripts/load.js";
import { FakeNode } from "./fake-node.js";
import { ALIAS, startWorker } from "./harness.js";

// Task 7.6: the load of `pnpm load:test` against the real Worker, with the PC played by `FakeNode`.

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
}, 60_000);
afterAll(() => worker.close());

const TOTAL = 62;
const REFUSED = 5;

it("answers one at a time, keeps four of a key waiting, refuses the others and logs each once", async () => {
  const node = await FakeNode.connect(worker.url, worker.nodeToken);
  const { key: apiKey } = await worker.createKey();
  let running = 0;
  const overlaps: number[] = [];
  const pc = (async () => {
    for (let n = 0; n < TOTAL - REFUSED; n++) {
      const { id, payload } = await node.nextRequest();
      if (++running > 1) overlaps.push(n);
      node.delta(id, "ANSWER-TEXT");
      // The long answers are the ten at once: all of them must arrive during the first.
      const { maxTokens } = payload.options as { maxTokens: number };
      if (maxTokens > 100) await new Promise((resolve) => setTimeout(resolve, 300));
      running--;
      node.done(id);
    }
  })();

  const report = await runLoad({ site: worker.url, apiKey, model: ALIAS });
  await pc;
  await node.close();

  expect(report.problems).toEqual([]);
  expect(report.lines).toContain("One after the other: 50 of 50 answered");
  expect(report.lines).toContain("At once: 5 of 10 answered, 5 refused with key_queue_full");
  expect(overlaps).toEqual([]);

  const codes = await vi.waitFor(async () => {
    const rows = await worker.db.select({ code: requestLogs.errorCode }).from(requestLogs);
    expect(rows).toHaveLength(TOTAL);
    return rows.map(({ code }) => code).filter((code) => code !== null);
  });
  expect(codes).toEqual(Array(REFUSED).fill("key_queue_full"));
}, 40_000);

describe("what it reports", () => {
  const KEY = "KEY-TEXT";
  const answered = () => new Response('data: {"x":"ANSWER-TEXT"}\n\ndata: [DONE]\n\n');
  const failed = (code: string, status: number, headers = {}) =>
    Response.json({ error: { message: "ANSWER-TEXT", code } }, { status, headers });
  const busy = () => failed("key_queue_full", 429, { "Retry-After": "10" });

  /** `answer` gets the number of the question: 1 warm-up, 2–51, 52–61 at once, 62. */
  const reportOf = async (answer: (n: number) => Response) => {
    let n = 0;
    const report = await runLoad({
      site: new URL("https://llm-hub.example.workers.dev"),
      apiKey: KEY,
      model: ALIAS,
      fetch: () => Promise.resolve().then(() => answer(++n)),
    });
    const text = [...report.lines, ...report.problems].join("\n");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("ANSWER-TEXT");
    return { questions: n, problems: report.problems };
  };

  it("is nothing when all went as designed", async () => {
    expect(await reportOf((n) => (n >= 57 && n <= 61 ? busy() : answered()))).toEqual({
      questions: 62,
      problems: [],
    });
  });

  it("stops at the first question when the PC is offline", async () => {
    expect(await reportOf(() => failed("node_offline", 503))).toEqual({
      questions: 1,
      problems: ["warm-up: node_offline"],
    });
  });

  it("stops when a question of the first fifty fails", async () => {
    expect(await reportOf((n) => (n < 21 ? answered() : failed("rate_limited", 429)))).toEqual({
      questions: 21,
      problems: ["question 20 of 50: rate_limited"],
    });
  });

  it.each<[string, (n: number) => Response, string[]]>([
    [
      "a queue that was not filled",
      answered,
      ["at once: the queue was not filled, so its limit was not tested"],
    ],
    [
      "a queue that holds too little",
      (n) => (n >= 56 && n <= 61 ? busy() : answered()),
      ["at once: 6 refused, not 5"],
    ],
    [
      "a refusal that does not say when to try again",
      (n) => (n === 61 ? failed("key_queue_full", 429) : n >= 57 && n <= 60 ? busy() : answered()),
      ["at once: refused without Retry-After"],
    ],
    [
      "another error in the crowd",
      (n) => (n === 56 ? failed("timeout", 504) : n >= 57 && n <= 61 ? busy() : answered()),
      ["at once: timeout"],
    ],
    [
      "a queue that stays blocked",
      (n) => (n >= 57 ? busy() : answered()),
      ["afterwards: key_queue_full"],
    ],
  ])("%s", async (_, answer, problems) => {
    expect((await reportOf(answer)).problems).toEqual(problems);
  });

  it("an answer that breaks off, a page that is not the API, and no connection", async () => {
    const warmUp = async (answer: () => Response) => (await reportOf(answer)).problems;
    expect(await warmUp(() => new Response("data: {}\n\n"))).toEqual(["warm-up: answer cut off"]);
    expect(await warmUp(() => new Response("<html>", { status: 502 }))).toEqual([
      "warm-up: status 502",
    ]);
    expect(
      await warmUp(() => {
        throw new TypeError("ANSWER-TEXT");
      }),
    ).toEqual(["warm-up: no answer (TypeError)"]);
  });
});
