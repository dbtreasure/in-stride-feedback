import { z } from "zod";
import { SCENARIO_IDS, type ScenarioId } from "@/lib/scenarios/transcripts";
import { CHAT_LIMITS, type ChatMessage } from "./types";

const uuid = z.uuid("That identifier is not valid.");

const messageSchema = z.object({
  /** Chosen by the browser, so a retried turn is stored once. */
  id: uuid.optional(),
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
  /** When present, the turn is stored under this conversation. */
  conversationId: uuid.optional(),
  messages: z
    .array(messageSchema)
    .min(1, "Send at least one message.")
    .max(
      CHAT_LIMITS.maxMessages,
      `Conversations are limited to ${CHAT_LIMITS.maxMessages} messages. Start a new conversation.`,
    ),
});

const scenarioRequestSchema = z.object({
  conversationId: uuid,
  scenario: z.object({
    id: z.enum(SCENARIO_IDS),
    step: z.number().int().min(0),
    /** Id for the attorney's scripted message. */
    messageId: uuid,
  }),
});

export interface ScenarioStep {
  id: ScenarioId;
  step: number;
  messageId: string;
}

export type ParsedChatRequest =
  | {
      ok: true;
      messages: ChatMessage[];
      conversationId?: string;
      /** Id of the attorney's latest message, when the browser sent one. */
      lastMessageId?: string;
    }
  | { ok: false; message: string };

export type ParsedScenarioRequest =
  | { ok: true; conversationId: string; scenario: ScenarioStep }
  | { ok: false; message: string };

export function isScenarioRequest(body: unknown): boolean {
  return typeof body === "object" && body !== null && "scenario" in body;
}

export function parseScenarioRequest(body: unknown): ParsedScenarioRequest {
  const result = scenarioRequestSchema.safeParse(body);
  if (!result.success) {
    return {
      ok: false,
      message: result.error.issues[0]?.message ?? "Invalid request.",
    };
  }
  return { ok: true, ...result.data };
}

export function parseChatRequest(body: unknown): ParsedChatRequest {
  const result = requestSchema.safeParse(body);
  if (!result.success) {
    return {
      ok: false,
      message: result.error.issues[0]?.message ?? "Invalid request.",
    };
  }
  const { conversationId } = result.data;
  const last = result.data.messages.at(-1);
  if (last?.role !== "user") {
    return { ok: false, message: "The last message must be from the user." };
  }
  return {
    ok: true,
    messages: result.data.messages.map(({ role, content }) => ({ role, content })),
    conversationId,
    lastMessageId: last.id,
  };
}
