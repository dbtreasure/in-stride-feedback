// Server only. The job that sends a report's receipt.
import { and, eq } from "drizzle-orm";
import { jobs, reports } from "@/lib/db/schema";
import type { EmailConfig } from "@/lib/email/config";
import type { EmailSender } from "@/lib/email/sender";
import { NonRetryableJobError, type JobHandler } from "@/lib/jobs/runner";
import { buildReceipt } from "./content";
import { canRetryReceipt } from "./retry";
import { getReceipt, markReceiptAccepted, markReceiptNotSent } from "./store";

/** Names a report's receipt throughout the provider's deduplication window. */
export function receiptIdempotencyKey(reportId: string): string {
  return `receipt/${reportId}`;
}

/**
 * Builds the handler for the send-receipt job.
 *
 * The only recipient is the configured test inbox, whatever address the
 * report's attorney has. With no test inbox nothing is sent and the receipt
 * says so. A receipt that is no longer queued is left alone, so a job that
 * runs again never sends a second email. The provider is fetched per attempt,
 * so one that is refused or not configured fails the attempt (and is retried)
 * instead of stopping the runner.
 */
export function createSendReceiptHandler(deps: {
  getSender: () => Promise<EmailSender>;
  getConfig: () => EmailConfig;
}): JobHandler {
  return async ({ db, job, now }) => {
    if (job.reportId === null) throw new Error("A send-receipt job needs a report.");
    const reportId = job.reportId;
    const [report] = await db
      .select({ reference: reports.reference })
      .from(reports)
      .where(eq(reports.id, reportId));
    const receipt = await getReceipt(db, reportId);
    if (!report || !receipt) throw new Error("The receipt of this job no longer exists.");
    if (receipt.state !== "queued") return;

    if (!canRetryReceipt(job, now)) {
      throw new NonRetryableJobError(
        "The provider’s 24-hour retry window has closed. Sending again could duplicate the receipt.",
      );
    }

    const { testInbox, inboundAddress } = deps.getConfig();
    if (testInbox === null) {
      await markReceiptNotSent(db, { reportId, reason: "no_test_inbox", now });
      return;
    }
    if (inboundAddress === null) {
      await markReceiptNotSent(db, { reportId, reason: "no_inbound_address", now });
      return;
    }

    const sender = await deps.getSender();
    // A timeout or dead worker can hide a successful send. Commit the start
    // before the first request, while this worker still owns the claim.
    if (job.payload.firstSendAt === null) {
      const [started] = await db
        .update(jobs)
        .set({ payload: { ...job.payload, firstSendAt: now.toISOString() } })
        .where(and(
          eq(jobs.id, job.id),
          eq(jobs.state, "running"),
          eq(jobs.attempts, job.attempts),
          eq(jobs.claimedAt, job.claimedAt!),
        ))
        .returning({ id: jobs.id });
      if (!started) return;
    }
    const { providerEmailId } = await sender.send({
      to: testInbox,
      ...buildReceipt({ reference: report.reference, inboundAddress }),
      idempotencyKey: receiptIdempotencyKey(reportId),
    });
    await markReceiptAccepted(db, { reportId, providerEmailId, now });
  };
}
