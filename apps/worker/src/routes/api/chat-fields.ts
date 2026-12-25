import { z } from "zod";

// Fields shared by chats and presets (API.md "Chat and presets").

export const MESSAGE_MAX = 32_000;
/** SECURITY §10; JSON can need 6 characters for one. */
export const CHAT_BODY_MAX_CHARS = 256 * 1024;

/** Kept as typed: leading spaces matter in code. */
export const messageText = z
  .string()
  .max(MESSAGE_MAX)
  .refine((text) => text.trim() !== "");

export const chatParams = z.strictObject({
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: z.number().int().min(1).optional(),
  think: z.boolean().optional(),
});
