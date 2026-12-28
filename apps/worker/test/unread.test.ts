import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNREAD_MAX_BYTES, UNREAD_TOTAL_MAX_BYTES } from "../src/hub/config.js";
import { ResponseSink } from "../src/hub/response-sink.js";
import { requestLogs } from "../src/db/schema.js";
import { UnreadLimit } from "../src/hub/unread-limit.js";
import { newApiKey } from "./api-key-helpers.js";
import { db } from "./db-helpers.js";
import { eventually, frame } from "./node-helpers.js";
import { ask, endV1, nextOf, ready, resetV1 } from "./v1-helpers.js";

// Clients that do not read their answer (task 13.4).

const encoder = {
  contentType: "text/plain",
  deferred: false,
  encode: (event: { content?: string }) => event.content ?? "",
} as unknown as ConstructorParameters<typeof ResponseSink>[0];
const MB = "x".repeat(1_000_000);

function answer(limit = new UnreadLimit()) {
  const left = vi.fn();
  const sink = new ResponseSink(encoder, left, false, limit);
  const write = (content: string, times = 1) => {
    for (let i = 0; i < times; i++) sink.event({ type: "delta", content });
  };
  const reader = sink.response.then(({ body }) => {
    if (body === null) throw new Error("no body");
    return body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  });
  return { sink, left, write, reader };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("an answer that nobody reads", () => {
  it("is cut off, and its request ends as if the client had left", async () => {
    const { sink, left, write, reader } = answer();
    write(MB, UNREAD_MAX_BYTES / MB.length + 1); // the last one was still allowed
    expect(sink.unread).toBeGreaterThan(UNREAD_MAX_BYTES);
    await Promise.resolve();
    expect(left).not.toHaveBeenCalled();
    write("x", 3);
    expect(sink.unread).toBe(0);
    await Promise.resolve();
    expect(left).toHaveBeenCalledOnce();
    sink.close();
    await expect((await reader).read()).rejects.toThrow("does not read");
  });

  it("does not concern a client that reads", async () => {
    const { left, write, reader } = answer();
    let bytes = 0;
    for (let i = 0; i < 10; i++) {
      write(MB);
      bytes += (await (await reader).read()).value?.byteLength ?? 0;
    }
    expect(bytes).toBe(10 * MB.length);
    expect(left).not.toHaveBeenCalled();
  });

  it("may be larger than the limit when it comes in one piece", async () => {
    const { sink, left, write, reader } = answer();
    write(MB.repeat(6));
    sink.close();
    expect((await (await reader).read()).value?.byteLength).toBe(6 * MB.length);
    expect(left).not.toHaveBeenCalled();
  });

  it("counts for all together also when it came in one piece", async () => {
    const limit = new UnreadLimit();
    const size = 5;
    const answers = Array.from({ length: UNREAD_TOTAL_MAX_BYTES / (size * MB.length) + 1 }, () =>
      answer(limit),
    );
    for (const { write } of answers) write(MB.repeat(size));
    answer(limit).write("x");
    await Promise.resolve();
    expect(answers.filter(({ left }) => left.mock.calls.length > 0)).toHaveLength(1);
  });

  it("costs only the client with the most unread text when all together are too much", async () => {
    const limit = new UnreadLimit();
    const each = 3;
    const answers = Array.from(
      { length: Math.floor(UNREAD_TOTAL_MAX_BYTES / (each * MB.length)) },
      () => answer(limit),
    );
    for (const { write } of answers) write(MB, each);
    const most = answers[2];
    most?.write("x");
    const reads = answer(limit);
    reads.write(MB, each);
    reads.write("x");
    reads.write("x");
    await Promise.resolve();
    expect(most?.left).toHaveBeenCalledOnce();
    for (const { left } of [...answers, reads].filter((a) => a !== most)) {
      expect(left).not.toHaveBeenCalled();
    }
  });
});

it("through the whole site, the PC is told to stop", async () => {
  await resetV1();
  const connector = await ready();
  const { key } = await newApiKey();
  const answer = ask(key, { stream: true });
  const { id } = await nextOf(connector, "inference.request");
  // JSON writes this character with 6 bytes, so few frames are enough.
  const content = "\u0001".repeat(15_000);
  const send = () => {
    connector.send(frame("inference.delta", { content }, { id }));
  };
  send();
  const { body, status } = await answer;
  expect(status).toBe(200);
  for (let i = 0; i < 60; i++) send();
  await nextOf(connector, "inference.cancel");
  await eventually(async () => {
    expect(await db().select().from(requestLogs)).toMatchObject([{ id, status: "cancelled" }]);
  });
  const reader = body?.getReader();
  const readAll = async () => {
    while ((await reader?.read())?.done === false);
  };
  await expect(readAll()).rejects.toThrow();
  await endV1();
});
