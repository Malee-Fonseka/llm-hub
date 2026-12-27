import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requestLogs } from "../src/db/schema.js";
import { questions, runLoad } from "../scripts/load.js";
import { FakeNode } from "./fake-node.js";
import { ALIAS, startWorker } from "./harness.js";

// Task 7.6: the load of `pnpm load:test` against the real Worker, with the PC played by `FakeNode`.

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
}, 60_000);
afterAll(() => worker.close());

const REFUSED = 5;

it.each([1, 2, 8])(
  "with %i at once, four more wait, the others are refused and each is logged once",
  async (parallel) => {
    const total = questions(parallel);
    expect(total).toBeLessThan(100); // the key's highest limit that the script asks for
    await worker.db.delete(requestLogs);
    const node = await FakeNode.connect(worker.url, worker.nodeToken, parallel);
    const { key: apiKey } = await worker.createKey();
    let running = 0;
    let most = 0;
    const played: Promise<void>[] = [];
    const pc = (async () => {
      for (let n = 0; n < total - REFUSED; n++) {
        const { id, payload } = await node.nextRequest();
        most = Math.max(most, ++running);
        node.delta(id, "ANSWER-TEXT");
        // All questions that are asked at once must arrive during the first of these long answers.
        const { maxTokens } = payload.options as { maxTokens: number };
        const play = async () => {
          if (maxTokens > 100) await new Promise((resolve) => setTimeout(resolve, 300));
          running--;
          node.done(id);
        };
        played.push(play());
      }
    })();

    const report = await runLoad({ site: worker.url, apiKey, model: ALIAS, parallel });
    await pc;
    await Promise.all(played);
    await node.close();

    expect(report.problems).toEqual([]);
    expect(report.lines).toContain("One after the other: 50 of 50 answered");
    expect(report.lines).toContain(
      `At once: ${String(parallel + 4)} of ${String(parallel + 9)} answered, 5 refused with key_queue_full`,
    );
    const speeds = report.lines.filter((line) => line.startsWith("Speed"));
    expect(speeds.map((line) => line.replaceAll(/\d+ (tokens|together)/g, "N $1"))).toEqual([
      "Speed with 1 at a time: N tokens per second each",
      ...(parallel === 1
        ? []
        : [`Speed with ${String(parallel)} at a time: N tokens per second each, N together`]),
    ]);
    expect(most).toBe(parallel);

    const codes = await vi.waitFor(async () => {
      const rows = await worker.db.select({ code: requestLogs.errorCode }).from(requestLogs);
      expect(rows).toHaveLength(total);
      return rows.map(({ code }) => code).filter((code) => code !== null);
    });
    expect(codes).toEqual(Array(REFUSED).fill("key_queue_full"));
  },
  40_000,
);

describe("what it reports", () => {
  const KEY = "KEY-TEXT";
  const answered = () => new Response('data: {"x":"ANSWER-TEXT"}\n\ndata: [DONE]\n\n');
  const failed = (code: string, status: number, headers = {}) =>
    Response.json({ error: { message: "ANSWER-TEXT", code } }, { status, headers });
  const busy = () => failed("key_queue_full", 429, { "Retry-After": "10" });

  /** `answer` gets the number of the question: 1 warm-up, 2–51, 52–53 speed, 54–63 at once, 64. */
  const reportOf = async (answer: (n: number) => Response, parallel?: number) => {
    let n = 0;
    const report = await runLoad({
      site: new URL("https://llm-hub.example.workers.dev"),
      apiKey: KEY,
      model: ALIAS,
      ...(parallel === undefined ? {} : { parallel }),
      fetch: () => Promise.resolve().then(() => answer(++n)),
    });
    const text = [...report.lines, ...report.problems].join("\n");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("ANSWER-TEXT");
    return { questions: n, problems: report.problems, lines: report.lines };
  };

  it("is nothing when all went as designed", async () => {
    expect(await reportOf((n) => (n >= 59 && n <= 63 ? busy() : answered()))).toMatchObject({
      questions: 64,
      problems: [],
    });
  });

  it("stops at the first question when the PC is offline", async () => {
    expect(await reportOf(() => failed("node_offline", 503))).toMatchObject({
      questions: 1,
      problems: ["warm-up: node_offline"],
    });
  });

  it("stops when a question of the first fifty fails", async () => {
    expect(
      await reportOf((n) => (n < 21 ? answered() : failed("rate_limited", 429))),
    ).toMatchObject({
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
      (n) => (n >= 58 && n <= 63 ? busy() : answered()),
      ["at once: 6 refused, not 5. Does the PC have PARALLEL_REQUESTS=1?"],
    ],
    [
      "a refusal that does not say when to try again",
      (n) => (n === 63 ? failed("key_queue_full", 429) : n >= 59 && n <= 62 ? busy() : answered()),
      ["at once: refused without Retry-After"],
    ],
    [
      "another error in the crowd",
      (n) => (n === 58 ? failed("timeout", 504) : n >= 59 && n <= 63 ? busy() : answered()),
      ["at once: timeout"],
    ],
    [
      "a queue that stays blocked",
      (n) => (n >= 59 ? busy() : answered()),
      ["afterwards: key_queue_full"],
    ],
  ])("%s", async (_, answer, problems) => {
    expect((await reportOf(answer)).problems).toEqual(problems);
  });

  it("a speed that could not be measured", async () => {
    const { problems } = await reportOf((n) => (n === 55 ? failed("timeout", 504) : answered()), 2);
    expect(problems).toEqual(["speed with 2: timeout"]);
  });

  it("the speed of each answer and of all together", async () => {
    /** 60 tokens in about 200 ms. */
    const slow = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            const end = 'data: {"usage":{"completion_tokens":60}}\n\ndata: [DONE]\n\n';
            controller.enqueue(new TextEncoder().encode(end));
            controller.close();
          },
        }),
      );
    const isSpeed = (n: number) => n >= 52 && n <= 57;
    const { lines } = await reportOf((n) => (isSpeed(n) ? slow() : answered()), 2);
    const [alone = [], both = []] = lines
      .filter((line) => line.startsWith("Speed"))
      .map((line) => [...line.matchAll(/(\d+) (?:tokens|together)/g)].map((m) => Number(m[1])));
    expect(alone).toHaveLength(1);
    expect(alone[0]).toBeGreaterThan(100);
    expect(alone[0]).toBeLessThanOrEqual(305);
    const [each = 0, together = 0] = both;
    expect(together / each).toBeGreaterThan(1.5);
    expect(together / each).toBeLessThan(2.1);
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
