import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { apiKeys, keyUsageMonthly, messages, requestLogs } from "../db/schema.js";
import type { ChatAnswer, RequestLogEntry, UsageCharge, UsageStore } from "../services/ports.js";

/** `request_logs` and `key_usage_monthly` (DATA_MODEL "Usage and metrics"). */
export class UsageRepository implements UsageStore {
  constructor(private readonly db: Db) {}

  async ended(entry: RequestLogEntry, charge?: UsageCharge, answer?: ChatAnswer): Promise<void> {
    await this.db.batch([
      this.db.insert(requestLogs).values(entry),
      ...(charge === undefined ? [] : [this.charge(charge)]),
      ...(answer === undefined ? [] : [this.answer(answer)]),
      ...(answer?.replaces === undefined
        ? []
        : [this.db.delete(messages).where(eq(messages.id, answer.replaces))]),
    ]);
  }

  /** Selects from the key, so it adds nothing when the key was deleted while the model was answering. */
  private charge({ apiKeyId, month, tokens }: UsageCharge) {
    return this.db
      .insert(keyUsageMonthly)
      .select(
        this.db
          .select({
            apiKeyId: apiKeys.id,
            month: sql`${month}`.as("month"),
            requests: sql`1`.as("requests"),
            tokens: sql`${tokens}`.as("tokens"),
          })
          .from(apiKeys)
          .where(eq(apiKeys.id, apiKeyId)),
      )
      .onConflictDoUpdate({
        target: [keyUsageMonthly.apiKeyId, keyUsageMonthly.month],
        set: {
          requests: sql`${keyUsageMonthly.requests} + 1`,
          tokens: sql`${keyUsageMonthly.tokens} + ${tokens}`,
        },
      });
  }

  /**
   * Selects from the message it follows, so it inserts nothing when the owner edited or deleted the
   * chat while the model was answering. The columns are in the order of the table.
   */
  private answer(m: ChatAnswer) {
    return this.db.insert(messages).select(
      this.db
        .select({
          id: sql`${m.id}`.as("id"),
          conversationId: messages.conversationId,
          role: sql`'assistant'`.as("role"),
          content: sql`${m.content}`.as("content"),
          reasoning: sql`${m.reasoning}`.as("reasoning"),
          model: sql`${m.model}`.as("model"),
          status: sql`${m.status}`.as("status"),
          truncated: sql`${m.truncated ? 1 : 0}`.as("truncated"),
          requestId: sql`${m.requestId}`.as("request_id"),
          createdAt: sql`${m.createdAt}`.as("created_at"),
        })
        .from(messages)
        .where(
          and(
            eq(messages.id, m.replaces ?? m.replyTo),
            eq(messages.conversationId, m.conversationId),
          ),
        ),
    );
  }

  async refused(entry: RequestLogEntry): Promise<void> {
    // If the hub has written a row after all, its row is the right one.
    await this.db.insert(requestLogs).values(entry).onConflictDoNothing();
  }
}
