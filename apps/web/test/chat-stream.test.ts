// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readChatStream, type ChatEvent } from "../src/lib/chat-stream";

const bytes = new TextEncoder();
/** A stream of these chunks, which then ends, or stays open. */
function streamOf(chunks: readonly Uint8Array[], onCancel?: () => void) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (onCancel === undefined) controller.close();
    },
    ...(onCancel === undefined ? {} : { cancel: onCancel }),
  });
}
async function read(body: ReadableStream<Uint8Array>) {
  const events: ChatEvent[] = [];
  for await (const event of readChatStream(body)) events.push(event);
  return events;
}

const TEXT = [
  'event: start\ndata: {"requestId":"r","messageId":"m","queueMs":0,"truncated":true}\n\n',
  'event: delta\ndata: {"reasoning":"Hm"}\n\n',
  'event: delta\ndata: {"content":"héllo 😀\\n\\nyou"}\n\n',
  'event: done\ndata: {"finishReason":"stop","usage":{"promptTokens":1,"completionTokens":3},"timings":{"totalMs":9,"tokensPerSec":null}}\n\n',
].join("");
const EVENTS = [
  { type: "start", messageId: "m", truncated: true },
  { type: "delta", reasoning: "Hm" },
  { type: "delta", content: "héllo 😀\n\nyou" },
  {
    type: "done",
    finishReason: "stop",
    usage: { completionTokens: 3 },
    timings: { totalMs: 9, tokensPerSec: null },
  },
];

describe("the chat stream", () => {
  it("is read whatever the size of its chunks, also inside a character", async () => {
    const all = bytes.encode(TEXT);
    for (const size of [1, 2, 7, 50, all.length]) {
      const chunks = Array.from({ length: Math.ceil(all.length / size) }, (_, n) =>
        all.slice(n * size, (n + 1) * size),
      );
      expect(await read(streamOf(chunks))).toEqual(EVENTS);
    }
  });

  it("skips the server's comments, wherever they are", async () => {
    const text = TEXT.replaceAll("event: ", ": waiting\n\nevent: ");
    expect(await read(streamOf([bytes.encode(text)]))).toEqual(EVENTS);
  });

  it("ends with an error event", async () => {
    const error = 'event: error\ndata: {"code":"timeout","message":"Too slow"}\n\n';
    expect(await read(streamOf([bytes.encode(error)]))).toEqual([
      { type: "error", code: "timeout", message: "Too slow" },
    ]);
  });

  it("fails when it ends too early", async () => {
    const early = TEXT.slice(0, TEXT.indexOf("event: done"));
    await expect(read(streamOf([bytes.encode(early)]))).rejects.toMatchObject({
      code: "interrupted",
    });
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError("network error"));
      },
    });
    await expect(read(broken)).rejects.toMatchObject({ code: "interrupted" });
  });

  it.each([
    "event: other\ndata: {}\n\n",
    "event: toString\ndata: {}\n\n",
    "event: delta\ndata: {nope\n\n",
    'event: delta\ndata: {"content":5}\n\n',
    "<!doctype html>\n\n",
  ])("refuses %j", async (text) => {
    await expect(read(streamOf([bytes.encode(text)]))).rejects.toMatchObject({ code: "internal" });
  });

  it("tells the server when the reader stops", async () => {
    let cancelled = false;
    const body = streamOf([bytes.encode(TEXT.slice(0, 100))], () => {
      cancelled = true;
    });
    for await (const event of readChatStream(body)) {
      expect(event.type).toBe("start");
      break;
    }
    expect(cancelled).toBe(true);
  });
});
