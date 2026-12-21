import { refusalFor, type Visitor } from "@/lib/access/persona";
import { getProviderMode } from "@/lib/ai/provider-mode";
import { SCENARIOS } from "@/lib/scenarios/transcripts";
import {
  isScenarioRequest,
  parseChatRequest,
  parseScenarioRequest,
} from "./request";
import type { ChatErrorBody, ChatErrorCode, ChatMessage } from "./types";

/** Runs the assistant over a conversation and yields its reply as text chunks. */
export type ChatRunner = (
  messages: ChatMessage[],
  signal: AbortSignal,
) => Promise<AsyncIterable<string>>;

/** Where turns are kept. The server's copy is the record of a conversation. */
export interface Transcript {
  saveAttorneyMessage(
    conversationId: string,
    message: { id: string; content: string },
  ): Promise<void>;
  saveEsquireMessage(conversationId: string, content: string, id: string): Promise<void>;
}

/** Scripted replies are sent in pieces so they read like a live reply. */
async function* inPieces(text: string, pauseMs: number): AsyncGenerator<string> {
  for (const piece of text.match(/\S+\s*/g) ?? [text]) {
    yield piece;
    if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}

export interface ChatHandlerDeps {
  /** Omit to run without storing anything. */
  transcript?: Transcript;
  /** Pause between pieces of a scripted reply. Defaults to a short one. */
  scenarioPauseMs?: number;
  /** Decides whether this request may use the assistant at all. */
  getVisitor: (request: Request) => Visitor;
  getProviderEnv: () => Readonly<Record<string, string | undefined>>;
  runAgent: ChatRunner;
  logError?: (message: string, error: unknown) => void;
}

function errorResponse(
  status: number,
  code: ChatErrorCode,
  message: string,
): Response {
  const body: ChatErrorBody = { error: { code, message } };
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isAuthError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error.status === 401 || error.status === 403)
  );
}

/**
 * Builds the POST handler for the chat endpoint.
 *
 * Access is checked first, so an unauthorised caller learns nothing about the
 * configuration and can never spend the server's OpenAI key.
 *
 * Failures that happen before any reply text exists (missing key, bad request,
 * rejected key, upstream outage) are returned as JSON with a status code, so
 * the browser can show a specific message. Once text is flowing the response
 * is a plain-text stream; a later failure aborts the stream.
 */
export function createChatHandler(deps: ChatHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  return async function handleChat(request: Request): Promise<Response> {
    const refusal = refusalFor(deps.getVisitor(request), ["attorney"]);
    if (refusal) return refusal;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "invalid_request", "Request body must be JSON.");
    }

    // Storing a turn must never cost the attorney the reply itself.
    const store = async (label: string, work: () => Promise<void> | undefined) => {
      try {
        await work();
      } catch (error) {
        logError(`[chat] could not store ${label}`, error);
      }
    };

    let conversationId: string | undefined;
    let run: () => Promise<AsyncIterable<string>>;

    if (isScenarioRequest(body)) {
      // A scripted turn: fixed text on both sides, no model and no key.
      const parsed = parseScenarioRequest(body);
      if (!parsed.ok) {
        return errorResponse(400, "invalid_request", parsed.message);
      }
      const turn = SCENARIOS[parsed.scenario.id].turns[parsed.scenario.step];
      if (!turn) {
        return errorResponse(400, "invalid_request", "That scenario has no such step.");
      }
      conversationId = parsed.conversationId;
      const id = conversationId;
      await store("the attorney's scripted message", () =>
        deps.transcript?.saveAttorneyMessage(id, {
          id: parsed.scenario.messageId,
          content: turn.attorney,
        }),
      );
      run = async () => inPieces(turn.esquire, deps.scenarioPauseMs ?? 12);
    } else {
      const env = deps.getProviderEnv();
      if (getProviderMode(env).mode !== "real") {
        return errorResponse(
          503,
          "missing_config",
          "Live research is disabled in this provider mode. Choose a scripted scenario instead.",
        );
      }
      if (!env.OPENAI_API_KEY?.trim()) {
        return errorResponse(
          503,
          "missing_config",
          "The assistant is not configured: OPENAI_API_KEY is not set on the server. Add it to .env.local (or the Vercel project settings) and restart.",
        );
      }
      const parsed = parseChatRequest(body);
      if (!parsed.ok) {
        return errorResponse(400, "invalid_request", parsed.message);
      }
      conversationId = parsed.conversationId;
      const last = parsed.messages.at(-1);
      if (conversationId && parsed.lastMessageId && last) {
        const id = conversationId;
        const message = { id: parsed.lastMessageId, content: last.content };
        await store("the attorney's message", () =>
          deps.transcript?.saveAttorneyMessage(id, message),
        );
      }
      run = () => deps.runAgent(parsed.messages, request.signal);
    }

    let chunks: AsyncIterator<string>;
    let first: IteratorResult<string>;
    try {
      const stream = await run();
      chunks = stream[Symbol.asyncIterator]();
      // Wait for the first chunk so that early failures (most commonly a
      // rejected key) surface as a proper error response, not a broken stream.
      first = await chunks.next();
    } catch (error) {
      logError("[chat] assistant run failed before streaming", error);
      if (isAuthError(error)) {
        return errorResponse(
          502,
          "upstream_auth",
          "OpenAI rejected the server's API key. Check OPENAI_API_KEY and restart.",
        );
      }
      return errorResponse(
        502,
        "upstream_error",
        "The assistant could not answer right now. Please try again.",
      );
    }

    // The browser uses this same id to ask about this reply even after a later turn.
    const replyId = crypto.randomUUID();
    const encoder = new TextEncoder();
    const out = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let next = first;
          let reply = "";
          while (!next.done) {
            reply += next.value;
            controller.enqueue(encoder.encode(next.value));
            next = await chunks.next();
          }
          // Stored before the stream closes, so the reply is on record by
          // the time the browser asks whether it earned a feedback prompt.
          if (conversationId && reply.trim()) {
            const id = conversationId;
            await store("Esquire's reply", () =>
              deps.transcript?.saveEsquireMessage(id, reply, replyId),
            );
          }
          controller.close();
        } catch (error) {
          logError("[chat] assistant run failed mid-stream", error);
          controller.error(error);
        }
      },
      async cancel() {
        await chunks.return?.();
      },
    });

    return new Response(out, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
        "X-Reply-Id": replyId,
      },
    });
  };
}
