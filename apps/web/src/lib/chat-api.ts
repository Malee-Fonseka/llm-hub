import { z } from "zod";
import { apiFetch, apiStream, queryString } from "@/lib/api";

// Chats and their messages (API.md "Chat and presets"). Answers are checked; unknown fields
// are dropped.

const ConversationSchema = z.object({
  id: z.string(),
  title: z.string(),
  model: z.string(),
  presetId: z.string().nullable(),
  pinned: z.boolean(),
  updatedAt: z.number(),
});
export type Conversation = z.infer<typeof ConversationSchema>;

const MessageSchema = z.object({
  id: z.string(),
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
  reasoning: z.string().nullable(),
  model: z.string().nullable(),
  status: z.enum(["complete", "cancelled", "error"]),
  truncated: z.boolean(),
  /** From the request log, which keeps 90 days. */
  stats: z
    .object({
      errorCode: z.string().nullable(),
      completionTokens: z.number().nullable(),
      tokensPerSec: z.number().nullable(),
    })
    .nullable(),
});
export type Message = z.infer<typeof MessageSchema>;

const ListSchema = z.object({
  pinned: z.array(ConversationSchema),
  items: z.array(ConversationSchema),
  nextCursor: z.string().nullable(),
});
const OpenedSchema = z.object({
  conversation: ConversationSchema,
  /** Oldest first. */
  messages: z.array(MessageSchema),
  nextCursor: z.string().nullable(),
});
export type OpenedChat = z.infer<typeof OpenedSchema>;

const at = (id: string) => `/api/conversations/${encodeURIComponent(id)}`;
const cursorQuery = (cursor: string | undefined) => queryString({ cursor });

/** What the model is asked: a new message, another answer, or another last message. */
export type Question =
  | { readonly kind: "send"; readonly content: string }
  | { readonly kind: "regenerate" }
  | { readonly kind: "edit"; readonly content: string };

const PATHS = { send: "messages", regenerate: "regenerate", edit: "edit-last" } as const;

export interface ChatChanges {
  readonly title?: string;
  readonly model?: string;
  readonly presetId?: string | null;
  readonly pinned?: boolean;
}

export const chatApi = {
  list: (cursor: string | undefined, signal: AbortSignal) =>
    apiFetch("GET", `/api/conversations?${cursorQuery(cursor)}`, { schema: ListSchema, signal }),
  open: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    apiFetch("GET", `${at(id)}?${cursorQuery(cursor)}`, { schema: OpenedSchema, signal }),
  /** At most 50, also pinned ones. A POST: addresses are logged. */
  search: async (query: string, signal: AbortSignal) => {
    const schema = z.object({ items: z.array(ConversationSchema) });
    const body = { query };
    return (await apiFetch("POST", "/api/conversations/search", { body, schema, signal })).items;
  },
  create: (body: { model: string; presetId?: string }) =>
    apiFetch("POST", "/api/conversations", { body, schema: ConversationSchema }),
  update: (id: string, body: ChatChanges) =>
    apiFetch("PATCH", at(id), { body, schema: ConversationSchema }),
  remove: (id: string) => apiFetch("DELETE", at(id)),
  /** The answer's stream; read it with `readChatStream`. */
  ask: (id: string, question: Question, signal: AbortSignal) =>
    apiStream(
      `${at(id)}/${PATHS[question.kind]}`,
      question.kind === "regenerate" ? {} : { content: question.content },
      signal,
    ),
};
