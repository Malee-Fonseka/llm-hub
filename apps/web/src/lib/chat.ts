import { ApiError, errorMessage } from "@/lib/api";
import type { Message } from "@/lib/chat-api";
import type { NodeStatus } from "@/lib/dashboard-api";
import { formatCount } from "@/lib/format";
import type { Alias, Model } from "@/lib/serving-api";

// Pure parts of the chat page.

/** An answer that is being written. */
export interface LiveAnswer {
  readonly chatId: string;
  /** The last stored message it follows; undefined at the start of a chat. */
  readonly after: string | undefined;
  /** The owner's text while the stored chat does not have it yet. */
  readonly question: string | undefined;
  /** Known once the model has the request. */
  readonly messageId: string | undefined;
  readonly truncated: boolean;
  readonly content: string;
  readonly reasoning: string;
}

/** The stored messages to show: without those that the answer being written replaces. */
export function shownMessages(
  messages: readonly Message[],
  live: LiveAnswer | undefined,
): readonly Message[] {
  if (live === undefined) return messages;
  return messages.slice(0, messages.findIndex((m) => m.id === live.after) + 1);
}

/** Where the new answer goes: after the message it answers, or in the place of an edited one. */
export function answersAfter(
  messages: readonly Message[],
  kind: "send" | "regenerate" | "edit",
): string | undefined {
  if (kind === "send") return messages.at(-1)?.id;
  const last = messages.findLastIndex((m) => m.role === "user");
  return messages[kind === "regenerate" ? last : last - 1]?.id;
}

export interface ModelOption {
  /** The model behind an alias, or the model itself. */
  readonly model: string;
  readonly value: string;
  readonly label: string;
}

/** What a chat can use: aliases of exposed models first, then the models themselves. */
export function modelOptions(models: readonly Model[], aliases: readonly Alias[]): ModelOption[] {
  const usable = models.filter((m) => m.installed && m.exposed);
  return [
    ...aliases
      .filter((a) => usable.some((m) => m.name === a.modelName))
      .map((a) => ({ model: a.modelName, value: a.alias, label: `${a.alias} (${a.modelName})` })),
    ...usable.map((m) => ({
      model: m.name,
      value: m.name,
      label: m.displayName === null ? m.name : `${m.displayName} (${m.name})`,
    })),
  ];
}

/** The alias that LOCAL_NODE and API.md use for the owner's everyday model. */
const USUAL_MODEL = "chat-default";
export const usualModel = (options: readonly ModelOption[]): ModelOption | undefined =>
  options.find((o) => o.value === USUAL_MODEL) ?? options[0];

/** Why nothing can be sent now. */
export function nodeNotice(node: NodeStatus | undefined): string | undefined {
  if (node === undefined) return undefined; // unknown: sending tells
  if (!node.online) return "Your PC is offline. You can write, and send when it is back.";
  if (node.paused) return "Your PC is paused. Resume it on the dashboard to send.";
  return undefined;
}

/** How often the page changes while the model writes: formatting a long answer takes time. */
export const SHOW_EVERY_MS = 100;

/** Why an answer failed, for the codes of API.md. */
const FAILURES = new Map([
  ["node_offline", "Your PC is offline."],
  ["node_disconnected", "Your PC went offline."],
  ["node_paused", "Your PC is paused."],
  ["queue_full", "Your PC is too busy."],
  ["queue_timeout", "Your PC was too busy."],
  ["model_not_found", "This model cannot be used. Choose another one."],
  ["timeout", "The model took too long."],
  ["engine_error", "The model could not finish the answer."],
]);

export const failureText = (code: string | null | undefined): string =>
  FAILURES.get(code ?? "") ?? "Something went wrong.";

/** Why a question was not answered at all. */
export const askFailure = (error: unknown): string =>
  (error instanceof ApiError ? FAILURES.get(error.code) : undefined) ?? errorMessage(error);

/** `qwen3:1.7b · 120 tokens · 38 tokens/s`, with what is known. */
export function answerStats({ model, stats }: Pick<Message, "model" | "stats">): string {
  const { completionTokens = null, tokensPerSec = null } = stats ?? {};
  return [
    model,
    completionTokens === null ? null : `${formatCount(completionTokens)} tokens`,
    tokensPerSec === null ? null : `${formatCount(Math.round(tokensPerSec))} tokens/s`,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}
