import { AppError, notFoundError } from "../errors.js";
import { HISTORY_MAX, streamAnswer, type AnswerDeps } from "./answer.js";
import type { HistoryMessage } from "./context.js";
import type { CallContext } from "./inference.js";
import { encodeCursor, type Page } from "./paging.js";
import type {
  ChatMessageRecord,
  ChatStore,
  ChatTurn,
  ConversationChanges,
  ConversationRecord,
  HubStream,
  NewUserMessage,
  PageCursor,
  PresetParams,
  TitleChange,
} from "./ports.js";
import { firstWords } from "./title.js";

// The owner's chats in the dashboard (API.md "Chat", ARCHITECTURE §5). The Worker stores the owner's
// message; the hub stores the answer when it ends (ADR-015). Never log titles or messages.

export const NEW_CHAT_TITLE = "New chat";
export const MESSAGES_PER_PAGE = 200;
const PINNED_MAX = 100;
const SEARCH_MAX = 50;
/** Two more, for the message and the answer that are replaced, to know whether there are others. */
const HISTORY_READ = HISTORY_MAX + 2;

type Entry = ChatTurn["history"][number];

export interface NewConversation {
  readonly model: string;
  readonly presetId: string | null;
}

/** For one answer only. */
export interface AnswerSettings {
  /** Undefined uses the chat's model. */
  readonly model?: string | undefined;
  readonly params?: PresetParams | undefined;
}

export interface NewMessage extends AnswerSettings {
  readonly content: string;
}

export interface ChatServiceDeps extends AnswerDeps {
  readonly chats: ChatStore;
}

const unknownPreset = (): AppError =>
  new AppError({
    code: "validation_failed",
    httpStatus: 400,
    message: "The preset does not exist",
    details: { fields: ["presetId"] },
  });

const nothingToAnswer = (): AppError =>
  new AppError({ code: "conflict", httpStatus: 409, message: "The chat has no message yet" });

const chatChanged = (): AppError =>
  new AppError({ code: "conflict", httpStatus: 409, message: "The chat has changed meanwhile" });

const isHistory = (m: Entry): m is Entry & HistoryMessage => m.role !== "system";
const isAnswer = (m: Entry): boolean => m.role === "assistant" && m.status === "complete";
const asked = ({ id, content }: NewUserMessage): Entry => ({
  id,
  content,
  role: "user",
  status: "complete",
});

const firstTitle = (history: readonly Entry[]): string | undefined => {
  const first = history.find((m) => m.role === "user");
  return first && firstWords(first.content);
};

/**
 * What to call the chat once it has these messages, or undefined when the owner or the model has
 * named it.
 */
function automaticTitle(turn: ChatTurn, history: readonly Entry[]): TitleChange | undefined {
  const { title } = turn.conversation;
  const to = firstTitle(history);
  const automatic = title === NEW_CHAT_TITLE || title === firstTitle(turn.history);
  return automatic && to !== undefined ? { from: title, to } : undefined;
}

export class ChatService {
  constructor(private readonly deps: ChatServiceDeps) {}

  /** Pinned chats come with the first page only. */
  async list(
    limit: number,
    after?: PageCursor,
  ): Promise<Page<ConversationRecord> & { pinned: ConversationRecord[] }> {
    const { chats } = this.deps;
    const [rows, pinned] = await Promise.all([
      chats.list(limit + 1, after),
      after === undefined ? chats.pinned(PINNED_MAX) : [],
    ]);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const more = rows.length > limit && last !== undefined;
    return {
      pinned,
      items,
      nextCursor: more ? encodeCursor({ at: last.updatedAt, id: last.id }) : null,
    };
  }

  search(text: string): Promise<ConversationRecord[]> {
    return this.deps.chats.search(text, SEARCH_MAX);
  }

  async create({ model, presetId }: NewConversation): Promise<ConversationRecord> {
    const { chats, clock, ids } = this.deps;
    if (presetId !== null && !(await chats.presetExists(presetId))) throw unknownPreset();
    const now = clock.now();
    const conversation: ConversationRecord = {
      id: ids.newId(),
      title: NEW_CHAT_TITLE,
      model,
      presetId,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    };
    await chats.create(conversation);
    return conversation;
  }

  /** The chat with its newest messages, or those before `before`, oldest first. */
  async open(
    id: string,
    before?: string,
  ): Promise<{
    conversation: ConversationRecord;
    messages: ChatMessageRecord[];
    nextCursor: string | null;
  }> {
    const { chats } = this.deps;
    const [conversation, rows] = await Promise.all([
      chats.find(id),
      chats.messages(id, MESSAGES_PER_PAGE + 1, before),
    ]);
    if (conversation === undefined) throw notFoundError();
    const messages = rows.slice(0, MESSAGES_PER_PAGE).reverse();
    const more = rows.length > MESSAGES_PER_PAGE;
    return { conversation, messages, nextCursor: more ? (messages[0]?.id ?? null) : null };
  }

  async update(id: string, changes: ConversationChanges): Promise<ConversationRecord> {
    const { chats } = this.deps;
    const { presetId } = changes;
    if (typeof presetId === "string" && !(await chats.presetExists(presetId))) {
      throw unknownPreset();
    }
    const conversation = await chats.update(id, changes);
    if (conversation === undefined) throw notFoundError();
    return conversation;
  }

  async delete(id: string): Promise<void> {
    if (!(await this.deps.chats.delete(id))) throw notFoundError();
  }

  /** Stores the owner's message, then streams the answer from the hub. */
  async send(id: string, message: NewMessage, call: CallContext): Promise<HubStream> {
    const { chats, clock, ids } = this.deps;
    const at = clock.now();
    const { turn } = await this.lastTurn(id);
    const added = { id: ids.newId(), conversationId: id, content: message.content, createdAt: at };
    const history = [...turn.history, asked(added)];
    const title = automaticTitle(turn, history);
    return this.answer({ ...turn, history }, message, { at, title: title?.to }, call, () =>
      chats.addUserMessage(added, title),
    );
  }

  /**
   * Answers the last message again. The old answer stays until the new one has some text; the hub
   * then replaces it. Also answers a message that never got an answer.
   */
  async regenerate(id: string, request: AnswerSettings, call: CallContext): Promise<HubStream> {
    const at = this.deps.clock.now();
    const { turn, last } = await this.lastTurn(id);
    if (last < 0) throw nothingToAnswer();
    const history = turn.history.slice(0, last + 1);
    const answers = turn.history.slice(last + 1);
    const title = automaticTitle(turn, history) && turn.conversation.title;
    return this.answer(
      { ...turn, history },
      request,
      { at, title, replaces: answers.at(-1)?.id },
      call,
    );
  }

  /**
   * Puts `message` in the place of the last message and its answer, and answers it. Changes nothing
   * unless the hub accepts the request and it is still the last message.
   */
  async editLast(id: string, message: NewMessage, call: CallContext): Promise<HubStream> {
    const { chats, clock, ids, hub } = this.deps;
    const at = clock.now();
    const { turn, last } = await this.lastTurn(id);
    const old = turn.history[last];
    if (old === undefined) throw nothingToAnswer();
    // A new id: an answer to the old text that is still being written is dropped when it ends.
    const added = { id: ids.newId(), conversationId: id, content: message.content, createdAt: at };
    const history = [...turn.history.slice(0, last), asked(added)];
    const title = automaticTitle(turn, history);
    const stream = await this.answer({ ...turn, history }, message, { at, title: title?.to }, call);
    try {
      if (!(await chats.replaceLast(old.id, added, title))) throw chatChanged();
    } catch (error) {
      await hub.cancel(call.requestId);
      throw error;
    }
    return stream;
  }

  /** The chat, and where the owner's last message is in its history (-1: nowhere). */
  private async lastTurn(id: string): Promise<{ turn: ChatTurn; last: number }> {
    const turn = await this.deps.chats.turn(id, HISTORY_READ);
    if (turn === undefined) throw notFoundError();
    return { turn, last: turn.history.findLastIndex((m) => m.role === "user") };
  }

  /** Asks the hub to answer the last message of `turn.history`. `store` runs once the model is known. */
  private async answer(
    turn: ChatTurn,
    settings: AnswerSettings,
    {
      at,
      title,
      replaces,
    }: { at: number; title: string | undefined; replaces?: string | undefined },
    call: CallContext,
    store?: () => Promise<void>,
  ): Promise<HubStream> {
    const { conversation, preset, history } = turn;
    const replyTo = history.at(-1)?.id;
    if (replyTo === undefined) throw nothingToAnswer();
    return streamAnswer(
      this.deps,
      {
        at,
        model: settings.model ?? conversation.model,
        systemPrompt: preset?.systemPrompt,
        params: settings.params ?? {},
        presetParams: preset?.params,
        history: history.filter(isHistory),
        chat: {
          conversationId: conversation.id,
          replyTo,
          ...(replaces === undefined ? {} : { replaces }),
          // The first answer that succeeds also gets the chat a better title.
          ...(title === undefined || history.some(isAnswer) ? {} : { title }),
        },
      },
      call,
      store,
    );
  }
}
