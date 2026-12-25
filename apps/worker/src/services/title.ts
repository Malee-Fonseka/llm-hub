import type { EnqueueBody } from "@llm-hub/protocol";
import type { RequestEnd } from "./usage.js";

// Titles nobody typed (ARCHITECTURE §5): first the beginning of the first message, then a few words
// from the model once it has answered. Titles are the owner's text: never log them.

const FIRST_WORDS_MAX = 48;
const TITLE_MAX = 64;
/** Of each message, so the request is quick and fits a small context. */
const EXCERPT_MAX = 500;
const MAX_TOKENS = 16;

/** Cut between characters: half of an emoji is not valid text. */
const cut = (text: string, max: number): string =>
  Array.from(text.slice(0, max * 2))
    .slice(0, max)
    .join("");

/** The beginning of a message, on one line and up to a whole word. */
export function firstWords(content: string): string {
  const text = content.trim().slice(0, 1000).replace(/\s+/g, " ").trim();
  const start = cut(text, FIRST_WORDS_MAX);
  if (start === text) return text;
  const lastSpace = start.lastIndexOf(" ");
  return `${lastSpace > 0 ? start.slice(0, lastSpace) : start}…`;
}

/**
 * The request for a better title after an answer, or undefined when there is nothing to do. It uses
 * the same model and context length as the chat: with others Ollama would load the model again.
 */
export function titleRequest(
  end: RequestEnd,
  requestId: string,
  at: number,
): EnqueueBody | undefined {
  const { body, answer, terminal } = end;
  if (body.record?.chat?.title === undefined || terminal?.type !== "done") return undefined;
  const question = body.messages.findLast((m) => m.role === "user")?.content;
  if (question === undefined || answer === undefined || answer.content.trim() === "") {
    return undefined;
  }
  const content = [
    "Write a title for this chat, in its language: at most five words, no quotes.",
    "Answer with the title only.",
    `\nUser: ${cut(question.trim(), EXCERPT_MAX)}`,
    `\nAssistant: ${cut(answer.content.trim(), EXCERPT_MAX)}`,
  ].join("\n");
  return {
    requestId,
    priority: "api", // the owner's next message goes first
    model: body.model,
    messages: [{ role: "user", content }],
    options: { numCtx: body.options.numCtx, maxTokens: MAX_TOKENS, temperature: 0.2, think: false },
    keepAlive: body.keepAlive,
    output: { format: "events" }, // read by the hub itself
    record: { at, source: "system", requestedModel: body.model },
  };
}

/** The title in what the model wrote, or undefined when it is not usable. */
export function cleanTitle(text: string, cutOff: boolean): string | undefined {
  const line = text.split("\n").find((part) => part.trim() !== "") ?? "";
  // Half a character: the limit is only a few letters in some scripts, and small models garble them.
  if (line.includes("\uFFFD")) return undefined;
  const words = line
    .replace(/^[\s#*_"'“”‘’\x60]*(title\s*:[\s#*_"'“”‘’\x60]*)?/i, "")
    .trim()
    .split(/\s+/);
  // Stopped by the limit: the last word may be half a word.
  if (cutOff && text.trim() === line.trim()) words.pop();
  const title = cut(words.join(" "), TITLE_MAX).replace(/[\s*_"'“”‘’\x60.,;:…-]+$/, "");
  return title === "" ? undefined : title;
}
