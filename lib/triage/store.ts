import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import {
  attorneys,
  feedbackPrompts,
  firms,
  messages,
  reports,
  triggers,
} from "@/lib/db/schema";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import type { TriageCardView } from "./card-view";
import { getInternal } from "./internal";

/** How many messages of the conversation a triage card quotes. */
export const EXCERPT_MESSAGE_LIMIT = 6;

/**
 * Everything a triage card shows about one report, or null when there is no
 * such report. For staff only: the caller checks the role first.
 *
 * The excerpt is the end of the conversation as it stood when the report was
 * prompted: it stops at the message that earned the feedback prompt. A report
 * no prompt led to has no trigger, and its excerpt stops where the
 * conversation stood when the report was made.
 *
 * Later card sections (tags, job state, groups, internal comments, upvotes)
 * belong beside this read, as further fields of the view.
 */
export async function getTriageCard(
  db: Db,
  reference: string,
): Promise<TriageCardView | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;

  const earned = alias(messages, "earned");
  const original = alias(reports, "original");
  const [report] = await db
    .select({
      id: reports.id,
      reference: reports.reference,
      rating: reports.rating,
      createdAt: reports.createdAt,
      comment: reports.comment,
      commentAuthorship: reports.commentSource,
      conversationId: reports.conversationId,
      customerName: attorneys.name,
      firmName: firms.name,
      triggerOutcome: triggers.outcome,
      triggerReason: triggers.reason,
      earnedMessageId: earned.id,
      earnedPosition: earned.position,
      source: reports.source,
      unknownSender: reports.unknownSender,
      emailFrom: reports.emailFrom,
      emailSubject: reports.emailSubject,
      followUpOf: original.reference,
    })
    .from(reports)
    .leftJoin(attorneys, eq(attorneys.id, reports.attorneyId))
    .leftJoin(firms, eq(firms.id, reports.firmId))
    .leftJoin(feedbackPrompts, eq(feedbackPrompts.id, reports.promptId))
    .leftJoin(triggers, eq(triggers.id, feedbackPrompts.triggerId))
    .leftJoin(earned, eq(earned.id, triggers.messageId))
    .leftJoin(original, eq(original.id, reports.followUpOf))
    .where(eq(reports.reference, reference));
  if (!report) return null;

  const excerpt =
    report.conversationId === null
      ? []
      : await db
          .select({
            id: messages.id,
            role: messages.role,
            content: messages.content,
          })
          .from(messages)
          .where(
            and(
              eq(messages.conversationId, report.conversationId),
              report.earnedPosition === null
                ? // Compared inside Postgres, which keeps the microseconds a
                  // JavaScript date would drop.
                  sql`${messages.createdAt} <= (select ${reports.createdAt} from ${reports} where ${reports.id} = ${report.id})`
                : lte(messages.position, report.earnedPosition),
            ),
          )
          .orderBy(desc(messages.position))
          .limit(EXCERPT_MESSAGE_LIMIT);

  const followUps = await db
    .select({ reference: reports.reference, createdAt: reports.createdAt })
    .from(reports)
    .where(eq(reports.followUpOf, report.id))
    .orderBy(asc(reports.createdAt), asc(reports.id));

  return {
    reference: report.reference,
    rating: report.rating,
    createdAt: report.createdAt.toISOString(),
    customerName: report.customerName,
    firmName: report.firmName,
    comment: report.comment,
    commentAuthorship: report.commentAuthorship,
    excerpt: excerpt.reverse().map((message) => ({
      ...message,
      earnedPrompt: message.id === report.earnedMessageId,
    })),
    trigger:
      report.triggerOutcome === null || report.triggerReason === null
        ? null
        : { outcome: report.triggerOutcome, reason: report.triggerReason },
    internal: await getInternal(db, report.id),
    source: report.source,
    unknownSender: report.unknownSender,
    emailFrom: report.emailFrom,
    emailSubject: report.emailSubject,
    followUpOf: report.followUpOf,
    followUps: followUps.map((followUp) => ({
      reference: followUp.reference,
      createdAt: followUp.createdAt.toISOString(),
    })),
  };
}
