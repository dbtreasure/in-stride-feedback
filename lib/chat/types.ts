/** One turn of the conversation as exchanged between browser and server. */
export type ChatRole = "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export type ChatErrorCode =
  | "access_locked"
  | "unauthorized"
  | "forbidden"
  | "missing_config"
  | "invalid_request"
  | "upstream_auth"
  | "upstream_error";

export interface ChatErrorBody {
  error: { code: ChatErrorCode; message: string };
}

export const CHAT_LIMITS = {
  maxMessages: 60,
  maxMessageChars: 8000,
} as const;
