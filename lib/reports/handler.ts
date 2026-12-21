import { recordingId } from "@/lib/analytics/replay";
import type { AccessDecision } from "@/lib/access/gate";
import type { Persona } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { REPORT_RATINGS, type Report, type ReportRating } from "@/lib/db/schema";
import {
  getLatestFormReport,
  InvalidReportInputError,
  isConversationId,
  saveRating,
  type RatedReport,
} from "./store";

export type ReportErrorCode =
  | "access_locked"
  | "unauthorized"
  | "forbidden"
  | "missing_config"
  | "invalid_request"
  | "unavailable";

/** What the attorney's browser is told about a report. Nothing internal. */
export interface ReportView {
  reference: string;
  rating: ReportRating;
}

export interface ReportHandlerDeps {
  /** Decides whether this request may use Esquire at all. */
  checkAccess: (request: Request) => AccessDecision;
  /**
   * The demo persona the request acts as, or null. When given, only the
   * attorney persona may use these handlers and new reports are attributed
   * to that attorney and firm. The app's route always gives it.
   */
  getPersona?: (request: Request) => Persona | null;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  /**
   * Called once for each report this request created, before the response is
   * returned. The app uses it to start the report's background jobs after
   * the response. A retried submission creates nothing and calls nothing.
   */
  onReportCreated?: (report: Report) => void;
  logError?: (message: string, error: unknown) => void;
}

function json(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function errorResponse(
  status: number,
  code: ReportErrorCode,
  message: string,
): Response {
  return json(status, { error: { code, message } });
}

function view(report: RatedReport): ReportView {
  return { reference: report.reference, rating: report.rating };
}

function isRating(value: unknown): value is ReportRating {
  return REPORT_RATINGS.includes(value as ReportRating);
}

/**
 * Builds the handlers for the feedback form's reports.
 *
 * Access is checked before anything else, so a caller without the demo
 * access code can neither write a report nor learn whether one exists.
 */
export function createReportHandlers(deps: ReportHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  function refuse(request: Request): Response | null {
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
    // Reports are an attorney's to send and read back; staff read them in
    // In Stride instead.
    if (deps.getPersona && deps.getPersona(request)?.role !== "attorney") {
      return errorResponse(
        403,
        "forbidden",
        "Only an attorney can send feedback. Switch to the attorney in the top bar.",
      );
    }
    return null;
  }

  async function withDb(
    work: (db: Db) => Promise<Response>,
  ): Promise<Response> {
    let db: Db;
    try {
      db = deps.getDb();
    } catch (error) {
      logError("[reports] database is not configured", error);
      return errorResponse(
        503,
        "missing_config",
        "Feedback cannot be saved: the database is not configured on the server.",
      );
    }
    try {
      return await work(db);
    } catch (error) {
      if (error instanceof InvalidReportInputError) {
        return errorResponse(400, "invalid_request", error.message);
      }
      logError("[reports] request failed", error);
      return errorResponse(
        503,
        "unavailable",
        "Your feedback could not be saved right now. Please try again.",
      );
    }
  }

  /** Saves a rating from the feedback form or a feedback prompt, once per submission key. */
  async function POST(request: Request): Promise<Response> {
    const refused = refuse(request);
    if (refused) return refused;

    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== "object" || body === null) {
      return errorResponse(400, "invalid_request", "Request body must be JSON.");
    }
    const { submissionKey, rating, conversationId, promptId } =
      body as Record<string, unknown>;
    if (typeof submissionKey !== "string" || !isRating(rating)) {
      return errorResponse(
        400,
        "invalid_request",
        "A submission key and a rating are required.",
      );
    }
    if (!isConversationId(conversationId)) {
      return errorResponse(400, "invalid_request", "A conversation is required.");
    }

    if (promptId !== undefined && !isConversationId(promptId)) {
      return errorResponse(
        400,
        "invalid_request",
        "The feedback prompt is not valid.",
      );
    }

    return withDb(async (db) => {
      // With a prompt this answers that prompt; without one it is the form.
      const { report, created } = await saveRating(db, {
        submissionKey,
        rating,
        recordingId: recordingId((body as Record<string, unknown>).recordingId),
        source: promptId ? "prompt" : "form",
        conversationId,
        promptId,
        attorneyId: deps.getPersona?.(request)?.attorneyId ?? undefined,
      });
      if (created) deps.onReportCreated?.(report);
      return json(created ? 201 : 200, { report: view(report) });
    });
  }

  /** The form report already saved in a conversation, if any. */
  async function GET(request: Request): Promise<Response> {
    const refused = refuse(request);
    if (refused) return refused;

    const conversationId = new URL(request.url).searchParams.get(
      "conversationId",
    );
    if (!isConversationId(conversationId)) {
      return errorResponse(400, "invalid_request", "A conversation is required.");
    }
    return withDb(async (db) => {
      const report = await getLatestFormReport(db, conversationId);
      return json(200, { report: report ? view(report) : null });
    });
  }

  return { GET, POST };
}
