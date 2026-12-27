import { and, desc, eq, gt, gte, lt, ne, notExists, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/client.js";
import { conversations, messages, presets, requestLogs } from "../db/schema.js";
import type {
  ChatMessageRecord,
  ChatStore,
  ChatTurn,
  ConversationChanges,
  ConversationRecord,
  PageCursor,
  NewUserMessage,
  TitleChange,
} from "../services/ports.js";
import { olderThan } from "./paging.js";
import { presetParams } from "./presets.js";

const newestFirst = [desc(conversations.updatedAt), desc(conversations.id)] as const;

/** Chats and their messages (DATA_MODEL "Chat"). */
export class ChatRepository implements ChatStore {
  constructor(private readonly db: Db) {}

  async list(limit: number, after?: PageCursor): Promise<ConversationRecord[]> {
    return this.db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.pinned, false),
          after === undefined
            ? undefined
            : olderThan(conversations.updatedAt, conversations.id, after),
        ),
      )
      .orderBy(...newestFirst)
      .limit(limit);
  }

  async pinned(limit: number): Promise<ConversationRecord[]> {
    return this.db
      .select()
      .from(conversations)
      .where(eq(conversations.pinned, true))
      .orderBy(...newestFirst)
      .limit(limit);
  }

  async search(text: string, limit: number): Promise<ConversationRecord[]> {
    return (
      this.db
        .select()
        .from(conversations)
        // `instr` instead of LIKE: `%` and `_` are ordinary characters in it.
        .where(sql`instr(lower(${conversations.title}), lower(${text})) > 0`)
        .orderBy(...newestFirst)
        .limit(limit)
    );
  }

  async find(id: string): Promise<ConversationRecord | undefined> {
    const [row] = await this.db.select().from(conversations).where(eq(conversations.id, id));
    return row;
  }

  async create(conversation: ConversationRecord): Promise<void> {
    await this.db.insert(conversations).values(conversation);
  }

  async update(id: string, changes: ConversationChanges): Promise<ConversationRecord | undefined> {
    const [row] = await this.db
      .update(conversations)
      .set(changes)
      .where(eq(conversations.id, id))
      .returning();
    return row;
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.db
      .delete(conversations)
      .where(eq(conversations.id, id))
      .returning({ id: conversations.id });
    return rows.length > 0;
  }

  async presetExists(id: string): Promise<boolean> {
    const rows = await this.db.select({ id: presets.id }).from(presets).where(eq(presets.id, id));
    return rows.length > 0;
  }

  async messages(id: string, limit: number, before?: string): Promise<ChatMessageRecord[]> {
    return this.db
      .select({
        id: messages.id,
        role: messages.role,
        content: messages.content,
        reasoning: messages.reasoning,
        model: messages.model,
        status: messages.status,
        truncated: messages.truncated,
        requestId: messages.requestId,
        createdAt: messages.createdAt,
        // Null as a whole when the log row is gone. Drizzle decides that by the first column, so it must
        // be one that is never null.
        stats: {
          httpStatus: requestLogs.httpStatus,
          errorCode: requestLogs.errorCode,
          promptTokens: requestLogs.promptTokens,
          completionTokens: requestLogs.completionTokens,
          ttftMs: requestLogs.ttftMs,
          totalMs: requestLogs.totalMs,
          tokensPerSec: requestLogs.tokensPerSec,
        },
      })
      .from(messages)
      .leftJoin(requestLogs, eq(requestLogs.id, messages.requestId))
      .where(
        and(
          eq(messages.conversationId, id),
          before === undefined ? undefined : lt(messages.id, before),
        ),
      )
      .orderBy(desc(messages.id))
      .limit(limit);
  }

  async turn(id: string, limit: number): Promise<ChatTurn | undefined> {
    // Three statements instead of a join: in a D1 batch, Drizzle mixes up columns with the same name.
    const [found, preset, history] = await this.db.batch([
      this.db.select().from(conversations).where(eq(conversations.id, id)),
      this.db
        .select({ systemPrompt: presets.systemPrompt, params: presets.params })
        .from(presets)
        .where(
          eq(
            presets.id,
            this.db
              .select({ id: conversations.presetId })
              .from(conversations)
              .where(eq(conversations.id, id)),
          ),
        ),
      this.db
        .select({
          id: messages.id,
          role: messages.role,
          content: messages.content,
          status: messages.status,
        })
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(desc(messages.id))
        .limit(limit),
    ]);
    const [conversation] = found;
    if (conversation === undefined) return undefined;
    const [row] = preset;
    return {
      conversation,
      preset:
        row === undefined
          ? null
          : {
              systemPrompt: row.systemPrompt,
              params: presetParams(row.params),
            },
      history: history.reverse(),
    };
  }

  async addUserMessage(message: NewUserMessage, title?: TitleChange): Promise<void> {
    await this.db.batch(this.newMessage(message, title));
  }

  async replaceLast(last: string, message: NewUserMessage, title?: TitleChange): Promise<boolean> {
    const { id, conversationId, content, createdAt } = message;
    const added = sql`exists (select 1 from ${messages} where ${messages.id} = ${id})`;
    const newer = alias(messages, "newer");
    const [inserted] = await this.db.batch([
      // Selects from the message it replaces, so it adds nothing when that is gone or not the last. The
      // columns are in the order of the table.
      this.db
        .insert(messages)
        .select(
          this.db
            .select({
              id: sql`${id}`.as("id"),
              conversationId: messages.conversationId,
              role: messages.role,
              content: sql`${content}`.as("content"),
              reasoning: sql`null`.as("reasoning"),
              model: sql`null`.as("model"),
              status: sql`'complete'`.as("status"),
              truncated: sql`0`.as("truncated"),
              requestId: sql`null`.as("request_id"),
              createdAt: sql`${createdAt}`.as("created_at"),
            })
            .from(messages)
            .where(
              and(
                eq(messages.id, last),
                eq(messages.conversationId, conversationId),
                notExists(
                  this.db
                    .select({ id: newer.id })
                    .from(newer)
                    .where(
                      and(
                        eq(newer.conversationId, conversationId),
                        eq(newer.role, "user"),
                        gt(newer.id, last),
                      ),
                    ),
                ),
              ),
            ),
        )
        .returning({ id: messages.id }),
      this.db
        .delete(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            gte(messages.id, last),
            ne(messages.id, id),
            added,
          ),
        ),
      this.touched(message, title, added),
    ]);
    return inserted.length === 1;
  }

  async retitle(id: string, { from, to }: TitleChange): Promise<void> {
    await this.db
      .update(conversations)
      .set({ title: to })
      .where(and(eq(conversations.id, id), eq(conversations.title, from)));
  }

  private newMessage(message: NewUserMessage, title: TitleChange | undefined) {
    return [
      this.db.insert(messages).values({ ...message, role: "user", status: "complete" }),
      this.touched(message, title),
    ] as const;
  }

  /** Moves the chat to the top, and gives it the title unless it has got another one. */
  private touched(
    { conversationId, createdAt }: NewUserMessage,
    title: TitleChange | undefined,
    condition?: SQL,
  ) {
    const renamed = title && {
      title: sql`case when ${conversations.title} = ${title.from} then ${title.to} else ${conversations.title} end`,
    };
    return this.db
      .update(conversations)
      .set({ updatedAt: createdAt, ...renamed })
      .where(and(eq(conversations.id, conversationId), condition));
  }
}
