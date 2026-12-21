// Server only. What the Inbox reads beyond the submissions themselves. For
// staff only: the caller checks the role first.
import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import {
  firms,
  reportTags,
  reports,
  tagProposals,
  tasks,
  type CommentSource,
  type ReportRating,
  type ReportSource,
} from "@/lib/db/schema";
import { listInboxReports } from "./list";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import { reportTitle } from "@/lib/reports/title";
import { needsTriage } from "./view";

/** One row of the Inbox list. Plain data, safe to hand to the browser. */
export type InboxRow = {
  reference: string;
  title: string;
  /** Null when the report is attributed to no firm. */
  firmName: string | null;
  /** Null for a report that carries no rating, such as one received by email. */
  rating: ReportRating | null;
  comment: string | null;
  commentSource: CommentSource | null;
  source: ReportSource;
  needsTriage: boolean;
  /** True when a triager has asked for urgent review. The reason stays on the card. */
  escalated: boolean;
  /** True for an emailed report whose address matched no known attorney. */
  unknownSender: boolean;
  /** The reference of the original report, when this one is a follow-up. */
  followUpOf: string | null;
};

/** Every report as the Inbox lists it, newest first. */
export async function listInboxRows(db: Db): Promise<InboxRow[]> {
  const listed = await listInboxReports(db);
  if (listed.length === 0) return [];
  const references = listed.map((report) => report.reference);
  const facts = await db
    .select({
      reference: reports.reference,
      taskTitle: tasks.title,
      emailSubject: reports.emailSubject,
      tagCount: sql<number>`(select count(*)::int from ${reportTags} where ${reportTags.reportId} = ${reports.id})`,
      undecidedProposalCount: sql<number>`(select count(*)::int from ${tagProposals} where ${tagProposals.reportId} = ${reports.id} and ${tagProposals.status} = 'proposed')`,
    })
    .from(reports)
    .leftJoin(tasks, eq(tasks.id, reports.taskId))
    .where(inArray(reports.reference, references));
  const byReference = new Map(facts.map((fact) => [fact.reference, fact]));

  return listed.map((report) => {
    const fact = byReference.get(report.reference);
    return {
      reference: report.reference,
      title: reportTitle({
        comment: report.comment,
        emailSubject: fact?.emailSubject ?? null,
        taskTitle: fact?.taskTitle ?? null,
        source: report.source,
        rating: report.rating,
      }),
      firmName: report.firmName,
      rating: report.rating,
      comment: report.comment,
      commentSource: report.commentSource,
      source: report.source,
      needsTriage: needsTriage({
        tagCount: fact?.tagCount ?? 0,
        undecidedProposalCount: fact?.undecidedProposalCount ?? 0,
      }),
      escalated: report.escalated,
      unknownSender: report.unknownSender,
      followUpOf: report.followUpOf,
    };
  });
}

/** What a triage card's lead and context lines need beyond the card itself. */
export type ReportContext = {
  recordingId?: string;
  source: ReportSource;
  /** The title of the task the report is about. Null when it is about none. */
  taskTitle: string | null;
  /** The firm's current monthly recurring revenue. Null when attributed to no firm. */
  firmMonthlyRecurringRevenueCents: number | null;
  needsTriage: boolean;
};

export async function getReportContext(db: Db, reference: string): Promise<ReportContext | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;
  const [row] = await db
    .select({
      source: reports.source,
      recordingId: reports.recordingId,
      taskTitle: tasks.title,
      firmMonthlyRecurringRevenueCents: firms.monthlyRecurringRevenueCents,
      tagCount: sql<number>`(select count(*)::int from ${reportTags} where ${reportTags.reportId} = ${reports.id})`,
      undecidedProposalCount: sql<number>`(select count(*)::int from ${tagProposals} where ${tagProposals.reportId} = ${reports.id} and ${tagProposals.status} = 'proposed')`,
    })
    .from(reports)
    .leftJoin(tasks, eq(tasks.id, reports.taskId))
    .leftJoin(firms, eq(firms.id, reports.firmId))
    .where(eq(reports.reference, reference));
  if (!row) return null;
  return {
    source: row.source,
    ...(row.recordingId ? { recordingId: row.recordingId } : {}),
    taskTitle: row.taskTitle,
    firmMonthlyRecurringRevenueCents: row.firmMonthlyRecurringRevenueCents,
    needsTriage: needsTriage(row),
  };
}

/**
 * A token that differs whenever anything a triage card shows about the
 * report has changed: the attorney's evidence, a background job, a proposal
 * or tag, or the internal material. It says only that something changed,
 * never what. Null when there is no such report.
 */
export async function getChangeToken(db: Db, reference: string): Promise<string | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;
  const result = await db.execute<{ token: string }>(sql`
    select md5(concat_ws('|',
      r.evidence_version,
      r.updated_at,
      (select concat(rc.state, ':', rc.not_sent_reason) from receipts rc where rc.report_id = r.id),
      (select concat(count(*), ':', max(j.updated_at)) from jobs j where j.report_id = r.id),
      (select concat(count(*), ':', max(p.created_at), ':', max(p.decided_at), ':', count(*) filter (where p.status = 'proposed'))
         from tag_proposals p where p.report_id = r.id),
      (select concat(count(*), ':', max(t.created_at)) from report_tags t where t.report_id = r.id),
      (select count(*) from internal_comments c where c.report_id = r.id),
      (select concat(count(*), ':', max(u.created_at)) from internal_upvotes u where u.report_id = r.id),
      (select count(*) from escalations e where e.report_id = r.id)
    )) as token
    from reports r
    where r.reference = ${reference}
  `);
  return result.rows[0]?.token ?? null;
}
