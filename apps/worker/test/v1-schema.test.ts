import { describe, expect, it } from "vitest";
import { AppError } from "../src/errors.js";
import { parseChatRequest } from "../src/openai/schema.js";

const BASE = { model: "chat-default", messages: [{ role: "user", content: "Hi" }] };

function refused(body: unknown): { code: string; param: string | undefined; message: string } {
  try {
    parseChatRequest(body);
  } catch (error) {
    if (error instanceof AppError && error.httpStatus === 400) return error;
    throw error;
  }
  throw new Error("accepted");
}

describe("parseChatRequest", () => {
  it("fills only the basics for a minimal request", () => {
    expect(parseChatRequest(BASE)).toEqual({
      model: "chat-default",
      messages: BASE.messages,
      stream: false,
      includeUsage: false,
      maxTokens: undefined,
      options: {},
    });
  });

  it("maps every supported field and ignores unknown ones", () => {
    const request = parseChatRequest({
      ...BASE,
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.5,
      top_p: 0.9,
      max_tokens: 10,
      stop: ["a", "b"],
      seed: 7,
      presence_penalty: -1,
      frequency_penalty: 2,
      n: 1,
      user: "someone",
      store: true,
    });
    expect(request).toEqual({
      model: "chat-default",
      messages: BASE.messages,
      stream: true,
      includeUsage: true,
      maxTokens: 10,
      options: {
        temperature: 0.5,
        topP: 0.9,
        stop: ["a", "b"],
        seed: 7,
        presencePenalty: -1,
        frequencyPenalty: 2,
      },
    });
  });

  it("treats null like an absent field", () => {
    const names = ["stream", "stream_options", "temperature", "top_p", "max_tokens", "stop"];
    names.push("max_completion_tokens", "seed", "presence_penalty", "frequency_penalty", "n");
    const nulls = Object.fromEntries(names.map((name) => [name, null]));
    expect(parseChatRequest({ ...BASE, ...nulls })).toEqual(parseChatRequest(BASE));
  });

  it("joins text parts, wraps a single stop, and prefers max_completion_tokens", () => {
    const parts = ["one", "two"].map((text) => ({ type: "text", text }));
    const request = parseChatRequest({
      model: "m",
      messages: [{ role: "user", content: parts }],
      stop: "END",
      max_tokens: 5,
      max_completion_tokens: 9,
    });
    expect(request.messages).toEqual([{ role: "user", content: "one\ntwo" }]);
    expect(request.options.stop).toEqual(["END"]);
    expect(request.maxTokens).toBe(9);
    expect(parseChatRequest({ ...BASE, stop: [] }).options).toEqual({});
  });

  it.each([
    ["tools", [{ type: "function" }]],
    ["tool_choice", "required"],
    ["functions", [{ name: "f" }]],
    ["function_call", { name: "f" }],
    ["response_format", { type: "json_object" }],
    ["logprobs", true],
    ["top_logprobs", 3],
    ["n", 2],
  ])("refuses %s when it asks for something", (name, value) => {
    expect(refused({ ...BASE, [name]: value })).toMatchObject({
      code: "unsupported_parameter",
      param: name,
    });
  });

  it.each([
    ["tools", []],
    ["tool_choice", "auto"],
    ["tool_choice", "none"],
    ["functions", []],
    ["function_call", "none"],
    ["response_format", { type: "text" }],
    ["logprobs", false],
    ["top_logprobs", 0],
    ["tools", null],
    ["response_format", null],
  ])("accepts %s = %j, which asks for nothing", (name, value) => {
    expect(parseChatRequest({ ...BASE, [name]: value })).toEqual(parseChatRequest(BASE));
  });

  it.each(["image_url", "input_audio", "file"])("refuses %s content parts", (type) => {
    const content = [{ type: "text", text: "Look" }, { type }];
    expect(refused({ model: "m", messages: [{ role: "user", content }] })).toMatchObject({
      code: "unsupported_parameter",
      param: "messages[0].content[1]",
    });
  });

  it.each([
    ["model", { model: undefined }],
    ["model", { model: "" }],
    ["model", { model: "m".repeat(129) }],
    ["messages", { messages: [] }],
    ["messages", { messages: Array(201).fill(BASE.messages[0]) }],
    ["messages[0].role", { messages: [{ role: "tool", content: "x" }] }],
    ["messages[0].content", { messages: [{ role: "user", content: null }] }],
    ["messages[0].content", { messages: [{ role: "user", content: [] }] }],
    ["stream", { stream: "yes" }],
    ["temperature", { temperature: 2.1 }],
    ["top_p", { top_p: -0.1 }],
    ["max_tokens", { max_tokens: 0 }],
    ["max_completion_tokens", { max_completion_tokens: 1.5 }],
    ["stop", { stop: ["a", "b", "c", "d", "e"] }],
    ["stop", { stop: "" }],
    ["seed", { seed: 0.5 }],
    ["presence_penalty", { presence_penalty: 3 }],
    ["frequency_penalty", { frequency_penalty: -3 }],
    ["n", { n: 0 }],
    ["n", { n: "1" }],
  ])("refuses a bad %s and names it", (param, change) => {
    expect(refused({ ...BASE, ...change })).toMatchObject({ code: "invalid_request", param });
  });

  it.each([[null], [[]], ["text"], [3]])("refuses the body %j", (body) => {
    expect(refused(body)).toMatchObject({ code: "invalid_request", param: undefined });
  });

  it("never repeats what was sent", () => {
    const { message } = refused({ ...BASE, messages: [{ role: "SECRET", content: "SECRET" }] });
    expect(message).not.toContain("SECRET");
  });
});
