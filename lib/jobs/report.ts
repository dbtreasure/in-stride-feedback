// Server only. The card and its POST must agree on which assessment is current.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { jobs, receipts, reports } from "@/lib/db/schema";
import { pendingReportComment } from "@/lib/linear/comment-job";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import { canRetryReceipt } from "@/lib/receipts/retry";
import { ASSESSMENT_JOB_KINDS, LINEAR_REPORT_COMMENT_JOB, PROPOSE_GROUP_JOB, SEND_RECEIPT_JOB } from "./kinds";
import { retryJob, type Tx } from "./runner";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function currentJobs(db: Db | Tx, reportId: string) {
  // Every Linear link has its own comment. The other kinds have one current job per report.
  const commentLink = sql`case when ${jobs.kind} = ${LINEAR_REPORT_COMMENT_JOB}
    then ${jobs.payload}->>'linkId' end`.inlineParams();
  const kinds = [...ASSESSMENT_JOB_KINDS, SEND_RECEIPT_JOB, LINEAR_REPORT_COMMENT_JOB];
  const rows = await db
    .selectDistinctOn([jobs.kind, commentLink], {
      id: jobs.id, kind: jobs.kind, state: jobs.state, createdAt: jobs.createdAt,
      payload: jobs.payload, receiptState: receipts.state,
    })
    .from(jobs)
    .leftJoin(receipts, eq(receipts.reportId, jobs.reportId))
    .where(and(eq(jobs.reportId, reportId), inArray(jobs.kind, kinds)))
    .orderBy(jobs.kind, commentLink, desc(jobs.createdAt), desc(jobs.id));

  return Promise.all(rows.map(async (job) => {
    let eligible = job.state === "failed";
    if (eligible && job.kind === SEND_RECEIPT_JOB) {
      eligible = job.receiptState === "queued" && canRetryReceipt(job);
    }
    if (eligible && job.kind === LINEAR_REPORT_COMMENT_JOB) {
      const { linkId } = job.payload;
      eligible = typeof linkId === "string" && UUID_PATTERN.test(linkId)
        && Boolean(await pendingReportComment(db, reportId, linkId));
    }
    return { id: job.id, kind: job.kind, state: job.state, eligible };
  }));
}

/** Tagging has its own inline retry. Only pass IDs and labels to the browser. */
export async function reportRetries(db: Db, reference: string) {
  if (!REFERENCE_PATTERN.test(reference)) return [];
  const [report] = await db.select({ id: reports.id }).from(reports)
    .where(eq(reports.reference, reference));
  if (!report) return [];
  const jobs = await currentJobs(db, report.id);
  return jobs.flatMap(({ id, kind, eligible }) => {
    if (!eligible) return [];
    switch (kind) {
      case PROPOSE_GROUP_JOB: return [{ id, label: "Retry group suggestion" }];
      case SEND_RECEIPT_JOB: return [{ id, label: "Retry receipt" }];
      case LINEAR_REPORT_COMMENT_JOB: return [{ id, label: "Retry Linear comment" }];
      default: return [];
    }
  });
}

export async function retryReportJob(db: Db, reference: string, jobId: string) {
  if (!REFERENCE_PATTERN.test(reference) || !UUID_PATTERN.test(jobId)) return "not_found";
  return db.transaction(async (tx) => {
    // A late comment takes this same lock before queuing a new assessment.
    const [report] = await tx.select({ id: reports.id }).from(reports)
      .where(eq(reports.reference, reference)).for("update");
    if (!report) return "not_found";
    const current = await currentJobs(tx, report.id);
    const job = current.find((row) => row.id === jobId);
    if (!job) return "not_found";
    if (job.state !== "failed") return "not_failed";
    if (!job.eligible) return "unavailable";
    const retried = await retryJob(tx, jobId, { reportId: report.id });
    return retried ? "retried" : "not_failed";
  });
}
