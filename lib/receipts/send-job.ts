// Server only. The job that sends a report's receipt.
import { eq } from "drizzle-orm";
import { reports } from "@/lib/db/schema";
import type { EmailConfig } from "@/lib/email/config";
import type { EmailSender } from "@/lib/email/sender";
import type { JobHandler } from "@/lib/jobs/runner";
import { buildReceipt } from "./content";
import { getReceipt, markReceiptAccepted, markReceiptNotSent } from "./store";

/** Names a report's receipt to the provider, so it is sent once however often the job runs. */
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
    const { providerEmailId } = await sender.send({
      to: testInbox,
      ...buildReceipt({ reference: report.reference, inboundAddress }),
      idempotencyKey: receiptIdempotencyKey(reportId),
    });
    await markReceiptAccepted(db, { reportId, providerEmailId, now });
  };
}
