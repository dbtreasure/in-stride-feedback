import type { AccessDecision } from "@/lib/access/gate";
import { parseChatRequest } from "./request";
import type { ChatErrorBody, ChatErrorCode, ChatMessage } from "./types";

/** Runs the assistant over a conversation and yields its reply as text chunks. */
export type ChatRunner = (
  messages: ChatMessage[],
  signal: AbortSignal,
) => Promise<AsyncIterable<string>>;

export interface ChatHandlerDeps {
  /** Decides whether this request may use the assistant at all. */
  checkAccess: (request: Request) => AccessDecision;
  getApiKey: () => string | undefined;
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
    const access = deps.checkAccess(request);
    if (access === "locked") {
      return errorResponse(
        503,
        "access_locked",
        "This demo is locked because no access code is configured on the server.",
      );
    }
    if (access !== "granted") {
      return errorResponse(
        401,
        "unauthorized",
        "Enter the demo access code to use the assistant. Reload the page to sign in again.",
      );
    }

    if (!deps.getApiKey()?.trim()) {
      return errorResponse(
        503,
        "missing_config",
        "The assistant is not configured: OPENAI_API_KEY is not set on the server. Add it to .env.local (or the Vercel project settings) and restart.",
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "invalid_request", "Request body must be JSON.");
    }

    const parsed = parseChatRequest(body);
    if (!parsed.ok) {
      return errorResponse(400, "invalid_request", parsed.message);
    }

    let chunks: AsyncIterator<string>;
    let first: IteratorResult<string>;
    try {
      const stream = await deps.runAgent(parsed.messages, request.signal);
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

    const encoder = new TextEncoder();
    const out = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let next = first;
          while (!next.done) {
            controller.enqueue(encoder.encode(next.value));
            next = await chunks.next();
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
      },
    });
  };
}
