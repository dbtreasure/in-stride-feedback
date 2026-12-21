import type { PromptView } from "@/lib/conversations/store";
import type { ScenarioId } from "@/lib/scenarios/transcripts";
import type { ChatErrorBody, ChatErrorCode, ChatMessage } from "./types";

export class ChatRequestError extends Error {
  constructor(
    readonly code: ChatErrorCode | "network" | "interrupted",
    message: string,
  ) {
    super(message);
    this.name = "ChatRequestError";
  }
}

function isErrorBody(value: unknown): value is ChatErrorBody {
  if (typeof value !== "object" || value === null || !("error" in value)) {
    return false;
  }
  const { error } = value;
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  );
}

/** A free turn sends the history; a scenario turn names its scripted step. */
export type ChatPayload =
  | {
      conversationId: string;
      messages: (ChatMessage & { id: string })[];
    }
  | {
      conversationId: string;
      scenario: { id: ScenarioId; step: number; messageId: string };
    };

/**
 * Asks whether a specific Esquire reply earned a feedback prompt. Any failure
 * means "no prompt": feedback must never get in the way of the chat.
 */
export async function fetchFeedbackPrompt(
  conversationId: string,
  replyId: string,
): Promise<PromptView | null> {
  try {
    const response = await fetch("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, replyId }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) return null;
    const { prompt, existingPrompt } = (await response.json()) as {
      prompt: PromptView | null;
      existingPrompt?: PromptView;
    };
    return prompt ?? existingPrompt ?? null;
  } catch {
    return null;
  }
}

/**
 * Sends the conversation and reports the reply as it streams in.
 * Rejects with ChatRequestError on failure, or with the browser's AbortError
 * when `signal` is aborted.
 */
export async function streamChatReply(
  payload: ChatPayload,
  options: { signal: AbortSignal; onText: (textSoFar: string) => void },
): Promise<{ content: string; replyId: string }> {
  let response: Response;
  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted) throw error;
    throw new ChatRequestError(
      "network",
      "Could not reach the server. Check your connection and try again.",
    );
  }

  if (!response.ok || !response.body) {
    const body: unknown = await response.json().catch(() => null);
    if (isErrorBody(body)) {
      throw new ChatRequestError(body.error.code, body.error.message);
    }
    throw new ChatRequestError(
      "upstream_error",
      `The server returned an unexpected response (${response.status}). Please try again.`,
    );
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += value;
      options.onText(text);
    }
  } catch (error) {
    if (options.signal.aborted) throw error;
    throw new ChatRequestError(
      "interrupted",
      "The reply was interrupted before it finished. Please try again.",
    );
  }

  if (!text.trim()) {
    throw new ChatRequestError(
      "upstream_error",
      "The assistant returned an empty reply. Please try again.",
    );
  }
  return { content: text, replyId: response.headers.get("X-Reply-Id") ?? crypto.randomUUID() };
}
