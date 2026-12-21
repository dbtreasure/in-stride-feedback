import { currentRecording } from "@/lib/analytics/replay";
import type { ReportRating } from "@/lib/db/schema";
import type {
  CommentedReportView,
  CommentErrorCode,
} from "./comment-handler";
import type { ReportErrorCode, ReportView } from "./handler";
import type { CommentBasis } from "./store";

export class ReportRequestError extends Error {
  constructor(
    readonly code: CommentErrorCode | "network",
    message: string,
  ) {
    super(message);
    this.name = "ReportRequestError";
  }
}

async function read(response: Response): Promise<ReportView | null> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error =
      typeof body === "object" && body !== null && "error" in body
        ? (body.error as { code: ReportErrorCode; message: string })
        : null;
    throw new ReportRequestError(
      error?.code ?? "unavailable",
      error?.message ?? "Your feedback could not be saved right now. Please try again.",
    );
  }
  return (body as { report: ReportView | null }).report;
}

async function call(input: string, init?: RequestInit): Promise<ReportView | null> {
  let response: Response;
  try {
    response = await fetch(input, { ...init, cache: "no-store" });
  } catch {
    throw new ReportRequestError(
      "network",
      "Could not reach the server. Check your connection and try again.",
    );
  }
  return read(response);
}

/** Saves a rating. Safe to repeat with the same submission key. */
export async function submitRating(input: {
  submissionKey: string;
  rating: ReportRating;
  conversationId: string;
  /** Present when answering a feedback prompt. */
  promptId?: string;
}): Promise<ReportView> {
  const report = await call("/api/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, recordingId: currentRecording() }),
  });
  if (!report) {
    throw new ReportRequestError(
      "unavailable",
      "Your feedback could not be saved right now. Please try again.",
    );
  }
  return report;
}

/** The form report already saved in this conversation, or null. */
export function fetchSavedReport(
  conversationId: string,
): Promise<ReportView | null> {
  return call(
    `/api/reports?conversationId=${encodeURIComponent(conversationId)}`,
  );
}

/**
 * Sends the one comment a report takes. Safe to repeat with the same words;
 * different words for a report that already has a comment are refused with
 * the code `already_commented`.
 */
export async function submitComment(input: {
  reference: string;
  conversationId: string;
  comment: string;
  /** Whether the attorney began from Esquire's suggested comment. */
  basis: CommentBasis;
}): Promise<CommentedReportView> {
  const failure = "Your comment could not be saved right now. Please try again.";
  let response: Response;
  try {
    response = await fetch("/api/reports/comment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      cache: "no-store",
    });
  } catch {
    throw new ReportRequestError(
      "network",
      "Could not reach the server. Check your connection and try again.",
    );
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error =
      typeof body === "object" && body !== null && "error" in body
        ? (body.error as { code: CommentErrorCode; message: string })
        : null;
    throw new ReportRequestError(
      error?.code ?? "unavailable",
      error?.message ?? failure,
    );
  }
  const report =
    typeof body === "object" && body !== null && "report" in body
      ? (body.report as CommentedReportView | null)
      : null;
  if (!report) throw new ReportRequestError("unavailable", failure);
  return report;
}
