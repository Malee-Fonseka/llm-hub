import type { HubEvent, InternalCode } from "@llm-hub/protocol";
import { describe, expect, it, vi } from "vitest";
import { encoderFor } from "../src/hub/encoders/index.js";
import { ResponseSink } from "../src/hub/response-sink.js";
import { publicError } from "../src/openai/errors.js";

const REQUEST = { requestId: "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d", now: 1_765_584_000_999 };
const HEAD = `"id":"chatcmpl-${REQUEST.requestId}"`;
const CHUNK = `{${HEAD},"object":"chat.completion.chunk","created":1765584000,"model":"chat-default"`;

const start: HubEvent = { type: "start", requestId: REQUEST.requestId, queueMs: 1 };
const done: HubEvent = {
  type: "done",
  finishReason: "stop",
  usage: { promptTokens: 12, completionTokens: 3 },
  timings: { queueMs: 1, totalMs: 9 },
};
const answer: HubEvent[] = [
  start,
  { type: "delta", reasoning: "SECRET thoughts" },
  { type: "delta", content: "Hel" },
  { type: "delta", reasoning: "more SECRET", content: 'lo "you"\n' },
];
const failed = (code: InternalCode): HubEvent => ({
  type: "error",
  code,
  message: "raw text",
  retryable: false,
});

function sinkFor(
  format: "openai-sse" | "openai-json" | "events",
  includeUsage = false,
  logged = false,
) {
  const output =
    format === "events" ? { format } : { format, publicModel: "chat-default", includeUsage };
  return new ResponseSink(encoderFor(output, REQUEST), vi.fn(), logged);
}

async function respond(sink: ResponseSink, events: readonly HubEvent[]): Promise<Response> {
  for (const event of events) sink.event(event);
  sink.close();
  return sink.response;
}

const OPENING = [
  `data: ${CHUNK},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}`,
  `data: ${CHUNK},"choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}`,
  `data: ${CHUNK},"choices":[{"index":0,"delta":{"content":"lo \\"you\\"\\n"},"finish_reason":null}]}`,
];
const FINISH = `data: ${CHUNK},"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`;
const USAGE = `data: ${CHUNK},"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}`;
const stream = (...blocks: string[]) => blocks.map((b) => `${b}\n\n`).join("");

describe("openai-sse", () => {
  it.each([
    [false, stream(...OPENING, FINISH, "data: [DONE]")],
    [true, stream(...OPENING, FINISH, USAGE, "data: [DONE]")],
  ])("writes exactly these bytes with includeUsage %s", async (includeUsage, expected) => {
    const res = await respond(sinkFor("openai-sse", includeUsage), [...answer, done]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(await res.text()).toBe(expected);
  });

  it("keeps the role, finish and end for an empty answer, and reports length", async () => {
    const text = await (
      await respond(sinkFor("openai-sse"), [start, { ...done, finishReason: "length" }])
    ).text();
    const [opening = ""] = OPENING;
    expect(text).toBe(stream(opening, FINISH.replace('"stop"', '"length"'), "data: [DONE]"));
  });

  it("ends with one error event and no [DONE] when it fails after the first token", async () => {
    const res = await respond(sinkFor("openai-sse"), [...answer, failed("NODE_DISCONNECTED")]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(
      stream(
        ...OPENING,
        'data: {"error":{"message":"raw text","type":"server_error","param":null,"code":"node_disconnected"}}',
      ),
    );
  });

  it("does not start the response before the first token, then starts at reasoning too", async () => {
    const sink = sinkFor("openai-sse");
    const started = vi.fn();
    void sink.response.then(started);
    sink.event(start);
    await Promise.resolve();
    expect(started).not.toHaveBeenCalled();
    sink.event({ type: "delta", reasoning: "hm" });
    await Promise.resolve();
    expect(started).toHaveBeenCalledOnce();
  });
});

describe("openai-json", () => {
  it("writes one chat.completion at the end, without reasoning", async () => {
    const res = await respond(sinkFor("openai-json"), [...answer, done]);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.text()).toBe(
      `{${HEAD},"object":"chat.completion","created":1765584000,"model":"chat-default",` +
        '"choices":[{"index":0,"message":{"role":"assistant","content":"Hello \\"you\\"\\n"},"finish_reason":"stop"}],' +
        '"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}',
    );
  });

  it("keeps the error's status even after tokens have arrived", async () => {
    const res = await respond(sinkFor("openai-json"), [...answer, failed("TIMEOUT_IDLE")]);
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ code: "TIMEOUT_IDLE", message: "raw text", logged: false });
  });
});

describe("an end before the response starts", () => {
  it.each([
    ["QUEUE_TIMEOUT", 503, "queue_timeout"],
    ["NODE_DISCONNECTED", 502, "node_disconnected"],
    ["MODEL_NOT_FOUND", 404, "model_not_found"],
    ["ENGINE_ERROR", 502, "engine_error"],
    ["ENGINE_OOM", 502, "engine_error"],
    ["PROTOCOL_ERROR", 502, "engine_error"],
    ["TIMEOUT_FIRST_TOKEN", 504, "timeout"],
    ["TIMEOUT_IDLE", 504, "timeout"],
    ["TIMEOUT_MAX_DURATION", 504, "timeout"],
  ] as const)("is a JSON rejection for %s", async (code, status, publicCode) => {
    const res = await respond(sinkFor("openai-sse"), [start, failed(code)]);
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code, logged: false });
    expect(publicError(code).code).toBe(publicCode);
  });

  it("says when the hub logs the request", async () => {
    const res = await respond(sinkFor("openai-sse", false, true), [failed("QUEUE_TIMEOUT")]);
    expect(await res.json()).toMatchObject({ code: "QUEUE_TIMEOUT", logged: true });
  });

  it("answers 499 when the request was cancelled", async () => {
    const res = await respond(sinkFor("openai-json"), [start]);
    expect(res.status).toBe(499);
    expect(await res.json()).toMatchObject({ code: "CANCELLED" });
  });

  it("stays in the stream for the events format, which starts at once", async () => {
    const res = await respond(sinkFor("events"), [failed("QUEUE_TIMEOUT")]);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("event: error");
  });
});
