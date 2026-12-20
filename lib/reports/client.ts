import type { ReportRating } from "@/lib/db/schema";
import type { ReportErrorCode, ReportView } from "./handler";

export class ReportRequestError extends Error {
  constructor(
    readonly code: ReportErrorCode | "network",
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
    body: JSON.stringify(input),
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
