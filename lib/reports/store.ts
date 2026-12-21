import { randomInt } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { enqueueReassessment } from "@/lib/assessment/evidence";
import type { Db } from "@/lib/db/client";
import {
  COMMENT_SOURCES,
  MAX_COMMENT_CHARS,
  REPORT_RATINGS,
  REPORT_SOURCES,
  attorneys,
  feedbackPrompts,
  firms,
  reports,
  tasks,
  triggers,
  type CommentSource,
  type Report,
  type ReportRating,
  type ReportSource,
} from "@/lib/db/schema";
import { PROPOSE_GROUP_JOB, PROPOSE_TAGS_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/runner";
import { queueReceipt } from "@/lib/receipts/store";

// Crockford base32: no I, L, O or U, so references survive being read aloud.
const REFERENCE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const REFERENCE_PATTERN = /^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/;
const SUBMISSION_KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isConversationId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export class InvalidReportInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidReportInputError";
  }
}

export function newReference(): string {
  let id = "";
  for (let i = 0; i < 8; i += 1) {
    id += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  }
  return `ESQ-${id}`;
}

export function isUniqueViolationOn(error: unknown, constraint: string): boolean {
  for (let e: unknown = error; typeof e === "object" && e !== null; ) {
    if ("code" in e && e.code === "23505") {
      return "constraint" in e && e.constraint === constraint;
    }
    e = "cause" in e ? e.cause : null;
  }
  return false;
}

/**
 * A report with a rating: every report made in Esquire. Only a report
 * received by email has none.
 */
export type RatedReport = Report & { rating: ReportRating };

export function isRatedReport(report: Report): report is RatedReport {
  return report.rating !== null;
}

export interface SaveRatingResult {
  report: RatedReport;
  /** False when this submission had already been saved (a retry). */
  created: boolean;
}

/**
 * Saves a rating as a new report, once per submission key.
 *
 * Retrying with the same key returns the report saved the first time, with
 * its original reference and rating, and creates nothing.
 */
export async function saveRating(
  db: Db,
  input: {
    submissionKey: string;
    recordingId?: string;
    rating: ReportRating;
    source: ReportSource;
    conversationId?: string;
    /** The feedback prompt being answered. Requires `source: "prompt"`. */
    promptId?: string;
    /** The attorney sending the report. Their firm is recorded with it. */
    attorneyId?: string;
  },
): Promise<SaveRatingResult> {
  if (!SUBMISSION_KEY_PATTERN.test(input.submissionKey)) {
    throw new InvalidReportInputError("The submission key is not valid.");
  }
  if (!REPORT_RATINGS.includes(input.rating)) {
    throw new InvalidReportInputError("The rating is not valid.");
  }
  if (!REPORT_SOURCES.includes(input.source)) {
    throw new InvalidReportInputError("The report source is not valid.");
  }
  if (
    input.conversationId !== undefined &&
    !isConversationId(input.conversationId)
  ) {
    throw new InvalidReportInputError("The conversation is not valid.");
  }

  // A prompt report takes its task from the prompt, which must belong to the
  // same conversation.
  let taskId: string | undefined;
  if (input.promptId !== undefined) {
    if (input.source !== "prompt" || !isConversationId(input.promptId)) {
      throw new InvalidReportInputError("The feedback prompt is not valid.");
    }
    const [prompt] = await db
      .select({ taskId: tasks.id, conversationId: tasks.conversationId })
      .from(feedbackPrompts)
      .innerJoin(tasks, eq(tasks.id, feedbackPrompts.taskId))
      .where(eq(feedbackPrompts.id, input.promptId));
    if (!prompt || prompt.conversationId !== input.conversationId) {
      throw new InvalidReportInputError("The feedback prompt is not valid.");
    }
    taskId = prompt.taskId;
  } else if (input.source === "prompt") {
    throw new InvalidReportInputError("The feedback prompt is not valid.");
  }

  // The report is attributed to the attorney and to the firm they are at now.
  let firmId: string | undefined;
  if (input.attorneyId !== undefined) {
    const [attorney] = isConversationId(input.attorneyId)
      ? await db
          .select({ firmId: attorneys.firmId })
          .from(attorneys)
          .where(eq(attorneys.id, input.attorneyId))
      : [];
    if (!attorney) {
      throw new InvalidReportInputError("The attorney is not known.");
    }
    firmId = attorney.firmId;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // The report and its background work are written together or not at
      // all (docs/adr/0002). A retried submission inserts nothing, so it
      // writes no second job.
      const inserted = await db.transaction(async (tx) => {
        const [report] = await tx
          .insert(reports)
          .values({
            reference: newReference(),
            submissionKey: input.submissionKey,
            recordingId: input.recordingId,
            rating: input.rating,
            source: input.source,
            conversationId: input.conversationId,
            attorneyId: input.attorneyId,
            firmId,
            taskId,
            promptId: input.promptId,
          })
          .onConflictDoNothing({ target: reports.submissionKey })
          .returning();
        if (report) {
          await enqueueJob(tx, { kind: PROPOSE_TAGS_JOB, reportId: report.id });
          await enqueueJob(tx, { kind: PROPOSE_GROUP_JOB, reportId: report.id });
          // The report's one receipt. Nothing else ever queues one.
          await queueReceipt(tx, report.id);
        }
        return report;
      });
      if (inserted && isRatedReport(inserted)) return { report: inserted, created: true };
      break;
    } catch (error) {
      // The prompt was already answered under another submission key: that
      // report is the answer, and this one is not created.
      if (input.promptId && isUniqueViolationOn(error, "reports_prompt_id_unique")) {
        const [answered] = await db
          .select()
          .from(reports)
          .where(eq(reports.promptId, input.promptId));
        if (answered && isRatedReport(answered)) return { report: answered, created: false };
      }
      // A random reference collided with an existing one: draw another.
      if (!isUniqueViolationOn(error, "reports_reference_unique")) throw error;
    }
  }

  const [existing] = await db
    .select()
    .from(reports)
    .where(eq(reports.submissionKey, input.submissionKey));
  if (!existing || !isRatedReport(existing)) {
    throw new Error("Could not save the rating. Please try again.");
  }
  return { report: existing, created: false };
}

export type SetCommentResult =
  /** `created` is false when the same comment had already been saved. */
  | { status: "saved"; report: Report; created: boolean }
  | { status: "already_commented"; report: Report }
  | { status: "not_found" };

/**
 * Adds the optional follow-up comment to an existing report. The comment
 * belongs to the same report as the rating; no second report is created.
 *
 * Sending the same comment again is a no-op that reports success. A different
 * comment on a report that already has one is refused: a submitted comment is
 * never replaced.
 */
export async function setComment(
  db: Db,
  input: { reference: string; comment: string; source: CommentSource },
): Promise<SetCommentResult> {
  const comment = input.comment.trim();
  if (!comment || comment.length > MAX_COMMENT_CHARS) {
    throw new InvalidReportInputError(
      `A comment must be between 1 and ${MAX_COMMENT_CHARS} characters.`,
    );
  }
  if (!COMMENT_SOURCES.includes(input.source)) {
    throw new InvalidReportInputError("The comment source is not valid.");
  }
  if (!REFERENCE_PATTERN.test(input.reference)) return { status: "not_found" };

  // The comment is new evidence: the evidence version moves and the
  // reassessment is written with it, or neither is (docs/adr/0002). A repeat
  // or a refused comment saves nothing, so it writes no job.
  const updated = await db.transaction(async (tx) => {
    const [report] = await tx
      .update(reports)
      .set({
        comment,
        commentSource: input.source,
        commentedAt: sql`now()`,
        evidenceVersion: sql`${reports.evidenceVersion} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(reports.reference, input.reference), isNull(reports.comment)))
      .returning();
    if (report) await enqueueReassessment(tx, { reportId: report.id });
    return report;
  });
  if (updated) return { status: "saved", report: updated, created: true };

  const existing = await getReportByReference(db, input.reference);
  if (!existing) return { status: "not_found" };
  // The same words again are the comment already saved, however the repeat
  // describes their authorship; what was recorded first stands.
  return existing.comment === comment
    ? { status: "saved", report: existing, created: false }
    : { status: "already_commented", report: existing };
}

/**
 * What the attorney began from: Esquire's suggested comment (sent as shown or
 * after accepting it for editing) or an empty field.
 */
export const COMMENT_BASES = ["suggestion", "own"] as const;
export type CommentBasis = (typeof COMMENT_BASES)[number];

/**
 * The attorney's one comment on a report they made in `conversationId`.
 *
 * Authorship is decided here, against the suggested comment stored for the
 * report's rating: the suggestion unchanged is `accepted`, a suggestion the
 * attorney changed is `edited`, anything else is `written`. A report that was
 * offered no suggestion (the feedback form) is always `written`.
 *
 * A report in another conversation is reported as not found.
 */
export async function addComment(
  db: Db,
  input: {
    reference: string;
    conversationId: string;
    comment: string;
    basis: CommentBasis;
  },
): Promise<SetCommentResult> {
  const comment = input.comment.trim();
  if (!comment || comment.length > MAX_COMMENT_CHARS) {
    throw new InvalidReportInputError(
      `A comment must be between 1 and ${MAX_COMMENT_CHARS} characters.`,
    );
  }
  if (!COMMENT_BASES.includes(input.basis)) {
    throw new InvalidReportInputError("The comment is not valid.");
  }
  if (
    !REFERENCE_PATTERN.test(input.reference) ||
    !isConversationId(input.conversationId)
  ) {
    return { status: "not_found" };
  }

  const [target] = await db
    .select({ rating: reports.rating, suggestions: triggers.suggestions })
    .from(reports)
    .leftJoin(feedbackPrompts, eq(feedbackPrompts.id, reports.promptId))
    .leftJoin(triggers, eq(triggers.id, feedbackPrompts.triggerId))
    .where(
      and(
        eq(reports.reference, input.reference),
        eq(reports.conversationId, input.conversationId),
      ),
    );
  // A report without a rating came by email: it was made in no conversation.
  if (!target || target.rating === null) return { status: "not_found" };

  const suggestion = target.suggestions?.[target.rating]?.trim();
  const source: CommentSource = !suggestion
    ? "written"
    : comment === suggestion
      ? "accepted"
      : input.basis === "suggestion"
        ? "edited"
        : "written";

  return setComment(db, { reference: input.reference, comment, source });
}

export async function getReportByReference(
  db: Db,
  reference: string,
): Promise<Report | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;
  const [report] = await db
    .select()
    .from(reports)
    .where(eq(reports.reference, reference));
  return report ?? null;
}

/**
 * The most recent report made with the feedback form in a conversation, or
 * null. This is what the form shows again after a reload.
 */
export async function getLatestFormReport(
  db: Db,
  conversationId: string,
): Promise<RatedReport | null> {
  if (!isConversationId(conversationId)) return null;
  const [report] = await db
    .select()
    .from(reports)
    .where(
      and(
        eq(reports.conversationId, conversationId),
        eq(reports.source, "form"),
      ),
    )
    .orderBy(desc(reports.createdAt))
    .limit(1);
  return report && isRatedReport(report) ? report : null;
}

/** A report as the In Stride Inbox lists it: the raw submission and who sent it. */
export interface ListedReport {
  reference: string;
  source: ReportSource;
  /** Null for a report received by email: it carries no rating. */
  rating: ReportRating | null;
  comment: string | null;
  commentSource: CommentSource | null;
  conversationId: string | null;
  /** Null when the report is attributed to nobody. */
  attorneyName: string | null;
  firmName: string | null;
  createdAt: Date;
  /** True for an emailed report whose sender matched no known attorney. */
  unknownSender: boolean;
  /** The reference of the original report, when this one is a follow-up. */
  followUpOf: string | null;
}

const LISTED_REPORTS_LIMIT = 200;

/** Every report, newest first, for staff. Never for an attorney. */
export async function listReports(db: Db): Promise<ListedReport[]> {
  const original = alias(reports, "original");
  return db
    .select({
      reference: reports.reference,
      source: reports.source,
      rating: reports.rating,
      comment: reports.comment,
      commentSource: reports.commentSource,
      conversationId: reports.conversationId,
      attorneyName: attorneys.name,
      firmName: firms.name,
      createdAt: reports.createdAt,
      unknownSender: reports.unknownSender,
      followUpOf: original.reference,
    })
    .from(reports)
    .leftJoin(attorneys, eq(attorneys.id, reports.attorneyId))
    .leftJoin(firms, eq(firms.id, reports.firmId))
    .leftJoin(original, eq(original.id, reports.followUpOf))
    .orderBy(desc(reports.createdAt), desc(reports.id))
    .limit(LISTED_REPORTS_LIMIT);
}
