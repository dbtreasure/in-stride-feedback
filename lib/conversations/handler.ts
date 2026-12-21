import type { AccessDecision } from "@/lib/access/gate";
import type { Classifier } from "@/lib/ai/classifier";
import type { Db } from "@/lib/db/client";
import { isConversationId } from "@/lib/reports/store";
import { classifyLatestTurn, openPromptForReply } from "./store";

export interface PromptHandlerDeps {
  checkAccess: (request: Request) => AccessDecision;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  /** Throws when no classifier can be used. */
  getClassifier: () => Promise<Classifier>;
  logError?: (message: string, error: unknown) => void;
}

function json(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function errorResponse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

/**
 * Builds the handler the browser calls after each Esquire reply: "did that
 * turn earn a feedback prompt?" The answer is decided and recorded on the
 * server; the browser only learns whether to show one.
 */
export function createPromptHandler(deps: PromptHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  return async function POST(request: Request): Promise<Response> {
    const access = deps.checkAccess(request);
    if (access === "locked") {
      return errorResponse(
        503,
        "access_locked",
        "This demo is locked because no access code is configured on the server.",
      );
    }
    if (access !== "granted") {
      return errorResponse(401, "unauthorized", "Enter the demo access code first.");
    }

    const body: unknown = await request.json().catch(() => null);
    const conversationId =
      typeof body === "object" && body !== null && "conversationId" in body
        ? body.conversationId
        : undefined;
    if (!isConversationId(conversationId)) {
      return errorResponse(400, "invalid_request", "A conversation is required.");
    }

    const replyId =
      typeof body === "object" && body !== null && "replyId" in body
        ? body.replyId
        : undefined;
    if (replyId !== undefined && !isConversationId(replyId)) {
      return errorResponse(400, "invalid_request", "The reply identifier is invalid.");
    }

    try {
      const db = deps.getDb();
      const { prompt, outcome } = await classifyLatestTurn(
        db,
        await deps.getClassifier(),
        conversationId,
        replyId,
      );
      // The outcome and reason stay on the server; they are for staff.
      if (!prompt && replyId && (outcome === "complaint" || outcome === "correction_begun")) {
        const existingPrompt = await openPromptForReply(db, conversationId, replyId);
        if (existingPrompt) return json(200, { prompt, existingPrompt });
      }
      return json(200, { prompt });
    } catch (error) {
      logError("[prompts] could not classify the reply", error);
      return errorResponse(
        503,
        "unavailable",
        "Feedback prompts are unavailable right now.",
      );
    }
  };
}
