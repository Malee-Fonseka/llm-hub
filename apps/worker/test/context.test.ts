import { chatMessages } from "@llm-hub/protocol";
import { describe, expect, it } from "vitest";
import {
  buildContext,
  estimateTokens,
  type ContextInput,
  type HistoryMessage,
} from "../src/services/context.js";

/** A message of exactly `tokens` estimated tokens that starts with `label`. */
const text = (label: string, tokens: number): string => label.padEnd((tokens - 4) * 4, ".");
const user = (content: string): HistoryMessage => ({ role: "user", content });
const assistant = (content: string): HistoryMessage => ({ role: "assistant", content });

/** 1,000 tokens for the chat: 2,256 − 1,000 for the answer − 256 margin. */
const build = (history: readonly HistoryMessage[], change: Partial<ContextInput> = {}) =>
  buildContext({ systemPrompts: [], history, contextLength: 2256, maxTokens: 1000, ...change });

const contents = ({ messages }: ReturnType<typeof build>) => messages.map((m) => m.content);

describe("estimateTokens", () => {
  it("counts 4 bytes per token, rounded up, and the markers around a message", () => {
    expect(estimateTokens("")).toBe(4);
    expect(estimateTokens("abcd")).toBe(5);
    expect(estimateTokens("abcde")).toBe(6);
    // 4 characters, but 12 bytes: other scripts need more tokens.
    expect(estimateTokens("日本語字")).toBe(7);
  });
});

describe("buildContext", () => {
  it("sends a chat that fits as it is, oldest first", () => {
    const history = [user("one"), assistant("two"), user("three")];
    expect(build(history)).toEqual({ messages: history, truncated: false });
  });

  it("fills the space exactly, and drops the oldest at one token more", () => {
    const newer = [assistant(text("b", 300)), user(text("c", 400))];
    const fits = [user(text("a", 300)), ...newer];
    expect(build(fits)).toEqual({ messages: fits, truncated: false });

    const over = build([user(text("a", 301)), user(text("b", 300)), user(text("c", 400))]);
    expect(over.truncated).toBe(true);
    expect(over.messages).toHaveLength(2);
  });

  it("leaves no gap: nothing older than the first message that does not fit", () => {
    const history = [user("small"), user(text("big", 900)), user("b"), user(text("c", 200))];
    expect(contents(build(history))).toEqual(["b", text("c", 200)]);
  });

  it("takes the system prompt's size off the space", () => {
    const history = [user(text("a", 500)), user(text("b", 500))];
    expect(build(history).truncated).toBe(false);
    const result = build(history, { systemPrompts: ["Be brief."] });
    expect(result.messages).toEqual([{ role: "system", content: "Be brief." }, history[1]]);
    expect(result.truncated).toBe(true);
  });

  it.each<[string, ContextInput["systemPrompts"], string | undefined]>([
    ["the request's first", ["request", "preset", "model"], "request"],
    ["then the preset's", [undefined, "preset", "model"], "preset"],
    ["then the model's", [undefined, null, "model"], "model"],
    ["not a blank one", ["  ", "", "model"], "model"],
    ["none at all", [undefined, null, null], undefined],
  ])("uses one system prompt: %s", (_label, systemPrompts, expected) => {
    const { messages } = build([user("Hi")], { systemPrompts });
    expect(messages).toEqual([
      ...(expected === undefined ? [] : [{ role: "system", content: expected }]),
      user("Hi"),
    ]);
  });

  it("always sends the last message, even when it does not fit", () => {
    const huge = user(text("huge", 5000));
    expect(build([huge])).toEqual({ messages: [huge], truncated: true });
    const systemPrompts = [text("system", 3000)];
    expect(build([user("a"), assistant("b"), huge], { systemPrompts })).toEqual({
      messages: [{ role: "system", content: systemPrompts[0] }, huge],
      truncated: true,
    });
  });

  it("keeps half the context for the chat when the longest answer would take all of it", () => {
    const history = [user(text("a", 400)), user(text("b", 400))];
    // 2,256 / 2 − 256 = 872 tokens.
    expect(build(history, { maxTokens: 2256 }).truncated).toBe(false);
    expect(build([user(text("x", 73)), ...history], { maxTokens: 2256 })).toEqual({
      messages: history,
      truncated: true,
    });
  });

  it("leaves out answers without text, which is not a cut, and keeps partial ones", () => {
    const history = [user("a"), assistant(""), user("b"), assistant("Part"), user("c")];
    expect(build(history)).toEqual({
      messages: [user("a"), user("b"), assistant("Part"), user("c")],
      truncated: false,
    });
  });

  it("does not start a cut chat with an answer", () => {
    const history = [
      user(text("a", 1000)),
      assistant("one"),
      assistant("two"),
      user("b"),
      assistant("three"),
      user("c"),
    ];
    expect(contents(build(history))).toEqual(["b", "three", "c"]);
    // The last message stays, whatever it is.
    expect(contents(build([user(text("a", 1000)), assistant("one")]))).toEqual(["one"]);
  });

  it("sends at most as many messages as the protocol takes", () => {
    const history = Array.from({ length: 205 }, (_, n) => user(String(n)));
    const wide = { contextLength: 100_000 };
    const plain = build(history, wide);
    expect(contents(plain)).toEqual(history.slice(5).map((m) => m.content));
    expect(plain.truncated).toBe(true);
    const { messages } = build(history, { ...wide, systemPrompts: ["Be brief."] });
    expect(messages).toHaveLength(200);
    expect(messages[1]).toEqual(history[6]);
    expect(chatMessages.safeParse(messages).success).toBe(true);
    expect(build(history.slice(5), wide).truncated).toBe(false);
  });

  it("copes with an empty chat", () => {
    expect(build([])).toEqual({ messages: [], truncated: false });
  });

  it("copies only the role and the text", () => {
    const stored = { ...assistant("Hi"), reasoning: "secret thoughts", id: "1" };
    expect(build([user("a"), stored, user("b")]).messages[1]).toEqual(assistant("Hi"));
  });
});
