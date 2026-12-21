// Server only. A report's receipt (see GLOSSARY.md): the one row that says
// how far its thank-you email has got. Staff only; never read for an attorney.
import { and, desc, eq, gt, inArray, notExists, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { jobs, receipts, reports, type Receipt, type ReceiptNotSentReason } from "@/lib/db/schema";
import { SEND_RECEIPT_JOB } from "@/lib/jobs/kinds";
import { enqueueJob, STALE_ATTEMPT_MS, type Tx } from "@/lib/jobs/runner";
import { MAX_ATTEMPTS } from "@/lib/jobs/schedule";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import { canRetryReceipt } from "./retry";
import type { CardReceipt } from "./view";

/**
 * Queues the receipt for a report: its row and the job that sends it. Call it
 * in the transaction that creates the report, and nowhere else.
 *
 * A report has at most one receipt. Asked again for the same report it writes
 * nothing, neither a receipt nor a job, and returns false.
 */
export async function queueReceipt(db: Db | Tx, reportId: string): Promise<boolean> {
  const [receipt] = await db
    .insert(receipts)
    .values({ reportId })
    .onConflictDoNothing({ target: receipts.reportId })
    .returning({ id: receipts.id });
  if (!receipt) return false;
  await enqueueJob(db, { kind: SEND_RECEIPT_JOB, reportId, payload: { firstSendAt: null } });
  return true;
}

export async function getReceipt(db: Db | Tx, reportId: string): Promise<Receipt | null> {
  const [receipt] = await db.select().from(receipts).where(eq(receipts.reportId, reportId));
  return receipt ?? null;
}

/**
 * The email provider accepted a queued receipt. Changes nothing, and returns
 * false, unless the receipt is still queued.
 */
export async function markReceiptAccepted(
  db: Db,
  input: { reportId: string; providerEmailId: string; now?: Date },
): Promise<boolean> {
  const changed = await db
    .update(receipts)
    .set({
      state: "accepted",
      providerEmailId: input.providerEmailId,
      updatedAt: input.now ?? new Date(),
    })
    .where(and(eq(receipts.reportId, input.reportId), eq(receipts.state, "queued")))
    .returning({ id: receipts.id });
  return changed.length > 0;
}

/** A queued receipt will not be sent, for the reason given. */
export async function markReceiptNotSent(
  db: Db,
  input: { reportId: string; reason: ReceiptNotSentReason; now?: Date },
): Promise<boolean> {
  const changed = await db
    .update(receipts)
    .set({ state: "not_sent", notSentReason: input.reason, updatedAt: input.now ?? new Date() })
    .where(and(eq(receipts.reportId, input.reportId), eq(receipts.state, "queued")))
    .returning({ id: receipts.id });
  return changed.length > 0;
}

/**
 * Check for an unknown provider ID and an outstanding send in one snapshot,
 * before applying the event. If acceptance commits during this check, we
 * either ask for redelivery or see the ID on the subsequent update.
 */
export async function receiptAcceptancePending(db: Db, providerEmailId: string, now: Date) {
  const known = db.select({ id: receipts.id }).from(receipts)
    .where(eq(receipts.providerEmailId, providerEmailId));
  const outstanding = await db
    .select({ payload: jobs.payload, createdAt: jobs.createdAt })
    .from(jobs)
    .innerJoin(receipts, eq(receipts.reportId, jobs.reportId))
    .where(and(
      eq(jobs.kind, SEND_RECEIPT_JOB),
      or(
        // Preserve the in-flight check for legacy jobs without a send timestamp.
        and(eq(jobs.state, "running"), gt(jobs.claimedAt, new Date(now.getTime() - STALE_ATTEMPT_MS))),
        // A timeout can leave an accepted email without its ID during backoff
        // or while waiting for a manual retry. Idle jobs have no send timestamp.
        and(
          inArray(jobs.state, ["running", "retrying", "pending", "failed"]),
          sql`${jobs.payload}->>'firstSendAt' is not null`,
        ),
      ),
      eq(receipts.state, "queued"),
      notExists(known),
    ));
  return outstanding.some((job) => job.payload.firstSendAt !== null && canRetryReceipt(job, now));
}

/**
 * What the email provider reported about an email it had accepted. Only the
 * provider's signed webhook may call this: it is the only way a receipt
 * becomes delivered or bounced.
 *
 * A bounce replaces a delivery; nothing replaces a bounce. A repeated report,
 * or one about an email that is no receipt of ours, changes nothing and
 * returns false.
 */
export async function recordProviderOutcome(
  db: Db,
  input: { providerEmailId: string; outcome: "delivered" | "bounced"; now?: Date },
): Promise<boolean> {
  const from = input.outcome === "delivered" ? (["accepted"] as const) : (["accepted", "delivered"] as const);
  const changed = await db
    .update(receipts)
    .set({ state: input.outcome, updatedAt: input.now ?? new Date() })
    .where(
      and(eq(receipts.providerEmailId, input.providerEmailId), inArray(receipts.state, [...from])),
    )
    .returning({ id: receipts.id });
  return changed.length > 0;
}

/**
 * The receipt section of one report's triage card, or null when there is no
 * such report. For staff only: the caller checks the role first.
 */
export async function getCardReceipt(db: Db, reference: string): Promise<CardReceipt | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;
  const [report] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.reference, reference));
  if (!report) return null;

  const [receipt, [job]] = await Promise.all([
    getReceipt(db, report.id),
    db
      .select({ state: jobs.state, attempts: jobs.attempts, lastError: jobs.lastError })
      .from(jobs)
      .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, SEND_RECEIPT_JOB)))
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(1),
  ]);
  const base = { notSentReason: null, failedAttempts: 0, maxAttempts: MAX_ATTEMPTS, error: null };
  if (!receipt) return { ...base, state: "none" };
  if (receipt.state !== "queued") {
    return { ...base, state: receipt.state, notSentReason: receipt.notSentReason };
  }
  // Still queued: the job says whether sending is waiting, retrying or has given up.
  if (job?.state === "failed") {
    return { ...base, state: "failed", failedAttempts: job.attempts, error: job.lastError };
  }
  const retrying = job?.state === "retrying" || (job?.state === "running" && job.attempts > 1);
  return {
    ...base,
    state: "queued",
    failedAttempts: retrying && job ? (job.state === "running" ? job.attempts - 1 : job.attempts) : 0,
    error: retrying ? (job?.lastError ?? null) : null,
  };
}
