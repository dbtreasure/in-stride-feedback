import type { Db } from "@/lib/db/client";
import type { Report, ReportRating } from "@/lib/db/schema";
import { COMMENT_MAX_CHARS } from "./comment-rules";
import type { ReportErrorCode, ReportHandlerDeps } from "./handler";
import {
  addComment,
  COMMENT_BASES,
  InvalidReportInputError,
  isConversationId,
  isRatedReport,
  type CommentBasis,
} from "./store";

export type CommentErrorCode =
  | ReportErrorCode
  | "not_found"
  | "already_commented";

/**
 * What the attorney's browser is told after commenting: their own report and
 * their own words. Authorship and everything else internal stay on the server.
 */
export interface CommentedReportView {
  reference: string;
  rating: ReportRating;
  comment: string;
}

function json(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function errorResponse(
  status: number,
  code: CommentErrorCode,
  message: string,
): Response {
  return json(status, { error: { code, message } });
}

function isBasis(value: unknown): value is CommentBasis {
  return COMMENT_BASES.includes(value as CommentBasis);
}

export interface CommentHandlerDeps extends ReportHandlerDeps {
  /**
   * Called once when this request saved the comment, before the response is
   * returned. The app uses it to start the report's reassessment after the
   * response. A repeated or refused comment saves nothing and calls nothing.
   */
  onCommentSaved?: (report: Report) => void;
}

/**
 * Builds the handler for the one comment an attorney may add to a report.
 *
 * Access is checked before anything else. The report is found only together
 * with the conversation it was made in, so a reference alone opens nothing.
 */
export function createCommentHandler(deps: CommentHandlerDeps) {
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
      return errorResponse(
        401,
        "unauthorized",
        "Enter the demo access code to send feedback. Reload the page to sign in again.",
      );
    }
    // A comment is the attorney's to add; staff discuss a report in In Stride.
    if (deps.getPersona && deps.getPersona(request)?.role !== "attorney") {
      return errorResponse(
        403,
        "forbidden",
        "Only an attorney can send feedback. Switch to the attorney in the top bar.",
      );
    }

    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== "object" || body === null) {
      return errorResponse(400, "invalid_request", "Request body must be JSON.");
    }
    const { reference, conversationId, comment, basis } =
      body as Record<string, unknown>;
    if (typeof reference !== "string" || !isConversationId(conversationId)) {
      return errorResponse(
        400,
        "invalid_request",
        "A report reference and its conversation are required.",
      );
    }
    if (
      typeof comment !== "string" ||
      !comment.trim() ||
      comment.trim().length > COMMENT_MAX_CHARS
    ) {
      return errorResponse(
        400,
        "invalid_request",
        `A comment must be between 1 and ${COMMENT_MAX_CHARS} characters.`,
      );
    }
    if (!isBasis(basis)) {
      return errorResponse(400, "invalid_request", "The comment is not valid.");
    }

    let db: Db;
    try {
      db = deps.getDb();
    } catch (error) {
      logError("[reports] database is not configured", error);
      return errorResponse(
        503,
        "missing_config",
        "Your comment cannot be saved: the database is not configured on the server.",
      );
    }

    try {
      const result = await addComment(db, {
        reference,
        conversationId,
        comment,
        basis,
      });
      // A report without a rating came by email and is no attorney's to comment on.
      if (result.status === "not_found" || !isRatedReport(result.report)) {
        return errorResponse(
          404,
          "not_found",
          "That report could not be found in this conversation.",
        );
      }
      if (result.status === "already_commented") {
        return errorResponse(
          409,
          "already_commented",
          "This report already has a comment, and a comment is never replaced.",
        );
      }
      const { report } = result;
      if (result.created) deps.onCommentSaved?.(report);
      const view: CommentedReportView = {
        reference: report.reference,
        rating: report.rating,
        comment: report.comment ?? "",
      };
      // 201 when this request saved the comment, 200 when it was a repeat.
      return json(result.created ? 201 : 200, { report: view });
    } catch (error) {
      if (error instanceof InvalidReportInputError) {
        return errorResponse(400, "invalid_request", error.message);
      }
      logError("[reports] comment failed", error);
      return errorResponse(
        503,
        "unavailable",
        "Your comment could not be saved right now. Please try again.",
      );
    }
  };
}
