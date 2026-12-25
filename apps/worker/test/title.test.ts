import type { EnqueueBody } from "@llm-hub/protocol";
import { describe, expect, it } from "vitest";
import { cleanTitle, firstWords, titleRequest } from "../src/services/title.js";
import type { RequestEnd } from "../src/services/usage.js";

describe("the first words of a message", () => {
  it.each([
    ["Hello", "Hello"],
    ["  How\n\tare you? ", "How are you?"],
    ["x".repeat(60), `${"x".repeat(48)}…`],
    [`${"word ".repeat(9)}wonderful`, `${"word ".repeat(9).trim()}…`],
    ["😀".repeat(60), `${"😀".repeat(48)}…`],
  ])("of %j are %j", (content, title) => {
    expect(firstWords(content)).toBe(title);
  });
});

describe("the model's title", () => {
  it.each([
    ["Cooking Rice", false, "Cooking Rice"],
    ['\n**Title: "Cooking Rice."**\nIt is about rice', false, "Cooking Rice"],
    ["## Rice", false, "Rice"],
    ["Rain on the peak, fal", true, "Rain on the peak"],
    ["अ\uFFFDोम्", false, undefined],
    ["What is Node.js?", false, "What is Node.js?"],
    ["How to cook ri", true, "How to cook"],
    ["Cooking Rice\nThis ti", true, "Cooking Rice"],
    ["Incomprehens", true, undefined],
    [' "" ', false, undefined],
    ["", false, undefined],
    ["y".repeat(100), false, "y".repeat(64)],
  ])("%j (cut off: %s) becomes %j", (text, cutOff, title) => {
    expect(cleanTitle(text, cutOff)).toBe(title);
  });
});

describe("the request for a title", () => {
  const ID = crypto.randomUUID();
  const body: EnqueueBody = {
    requestId: ID,
    priority: "interactive",
    model: "m",
    messages: [
      { role: "system", content: "SYSTEM" },
      { role: "user", content: "q".repeat(5000) },
    ],
    options: { numCtx: 512, maxTokens: 900, think: true },
    keepAlive: "5m",
    output: { format: "chat", messageId: ID, truncated: false },
    record: {
      at: 1,
      source: "chat",
      requestedModel: "alias",
      chat: { conversationId: ID, messageId: ID, replyTo: ID, title: "T" },
    },
  };
  const end: RequestEnd = {
    body,
    terminal: {
      type: "done",
      finishReason: "stop",
      usage: { promptTokens: 1, completionTokens: 1 },
      timings: { queueMs: 0, totalMs: 1 },
    },
    queueMs: 0,
    ttftMs: 1,
    totalMs: 1,
    writtenBytes: 5000,
    answer: { content: "a".repeat(5000), reasoning: "" },
  };

  it("is short, waits behind the owner's messages and keeps the model loaded as it is", () => {
    const request = titleRequest(end, ID, 9);
    expect(request).toMatchObject({
      priority: "api",
      options: { numCtx: 512, maxTokens: 16, think: false },
      keepAlive: "5m",
      record: { at: 9, source: "system", requestedModel: "m" },
    });
    expect(request?.messages).toHaveLength(1);
    expect(request?.messages[0]?.content.length).toBeLessThan(1200);
    expect(request?.record).not.toHaveProperty("chat");
  });

  it("is not made without a good answer, or when the chat has a title", () => {
    const record = { at: 1, source: "chat", requestedModel: "m" } as const;
    for (const other of [
      { terminal: undefined },
      { terminal: { type: "error", code: "ENGINE_OOM", message: "", retryable: false } },
      { answer: { content: " ", reasoning: "Hm" } },
      { body: { ...body, record } },
    ] as const) {
      expect(titleRequest({ ...end, ...other }, ID, 9)).toBeUndefined();
    }
  });
});
