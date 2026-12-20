import { z } from "zod";
import { CHAT_LIMITS, type ChatMessage } from "./types";

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z
    .string()
    .trim()
    .min(1, "Messages cannot be empty.")
    .max(
      CHAT_LIMITS.maxMessageChars,
      `Messages are limited to ${CHAT_LIMITS.maxMessageChars} characters.`,
    ),
});

const requestSchema = z.object({
  messages: z
    .array(messageSchema)
    .min(1, "Send at least one message.")
    .max(
      CHAT_LIMITS.maxMessages,
      `Conversations are limited to ${CHAT_LIMITS.maxMessages} messages. Start a new conversation.`,
    ),
});

export type ParsedChatRequest =
  | { ok: true; messages: ChatMessage[] }
  | { ok: false; message: string };

export function parseChatRequest(body: unknown): ParsedChatRequest {
  const result = requestSchema.safeParse(body);
  if (!result.success) {
    return {
      ok: false,
      message: result.error.issues[0]?.message ?? "Invalid request.",
    };
  }
  const { messages } = result.data;
  if (messages.at(-1)?.role !== "user") {
    return { ok: false, message: "The last message must be from the user." };
  }
  return { ok: true, messages };
}
