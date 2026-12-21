// Server only. Inbound email: feedback sent by email becomes a report in the
// same Inbox as every other (see GLOSSARY.md: report, follow-up, unknown
// sender).
//
// The email is untrusted. Its text is stored as plain text and cut to size
// (text.ts); nothing in it decides anything except two lookups: the sender's
// address against the known attorneys, and a report reference in the subject.
// The From header is taken as given: nothing here checks that the sender
// really controls that address.
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { attorneys, reports, type Report } from "@/lib/db/schema";
import type { EmailReader } from "@/lib/email/reader";
import { ASSESSMENT_JOB_KINDS } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/runner";
import { queueReceipt } from "@/lib/receipts/store";
import { isUniqueViolationOn, newReference } from "@/lib/reports/store";
import { MAX_SENDER_CHARS, emailAddress, messageText, referencesIn, subjectLine } from "./text";

export type IngestResult =
  /** The email became this report. */
  | { status: "created"; report: Report }
  /** A report already exists for this email: a repeated event. Nothing was written. */
  | { status: "duplicate" }
  /** The provider has no email with that id. Nothing was written. */
  | { status: "missing" }
  /** The email was not sent to the inbound address. Nothing was written. */
  | { status: "not_addressed" };

async function alreadyIngested(db: Db, emailId: string): Promise<boolean> {
  const [existing] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.inboundEmailId, emailId));
  return existing !== undefined;
}

/**
 * The original report a subject cites: the first cited reference that is a
 * known report. Citing a follow-up leads to that follow-up's original, so
 * every follow-up of one problem is linked to the same report.
 */
async function originalCitedIn(db: Db, subject: string): Promise<string | null> {
  const cited = referencesIn(subject);
  if (cited.length === 0) return null;
  const known = await db
    .select({ id: reports.id, reference: reports.reference, followUpOf: reports.followUpOf })
    .from(reports)
    .where(inArray(reports.reference, cited));
  for (const reference of cited) {
    const report = known.find((candidate) => candidate.reference === reference);
    if (report) return report.followUpOf ?? report.id;
  }
  return null;
}

/**
 * Turns one received email into one report, once per email id.
 *
 * The message is fetched from the provider by id. The report has no rating,
 * the message as its comment and the source email. A sender whose address is
 * a known attorney's is attributed to that attorney and firm and is queued
 * one receipt; any other sender is kept as an unknown sender, for no firm and
 * with no receipt. A known reference in the subject makes the report a
 * follow-up of that report, which is not changed. The report gets the same
 * assessment jobs as any other.
 *
 * Throws when the provider cannot be asked or no inbound address is
 * configured, so that the provider sends the event again later.
 */
export async function ingestInboundEmail(
  db: Db,
  input: {
    reader: EmailReader;
    /** The address attorneys write to (INBOUND_EMAIL_ADDRESS). */
    inboundAddress: string | null;
    /** The provider's id for the received email, from its signed event. */
    emailId: string;
    now?: Date;
  },
): Promise<IngestResult> {
  const { emailId } = input;
  const inboundAddress = input.inboundAddress?.trim().toLowerCase();
  if (!inboundAddress) {
    throw new Error("INBOUND_EMAIL_ADDRESS is not set on the server, so no inbound email is ingested.");
  }
  // A repeated event is settled before the provider is asked for anything.
  if (await alreadyIngested(db, emailId)) return { status: "duplicate" };

  const email = await input.reader.getReceivedEmail(emailId);
  if (!email) return { status: "missing" };

  const recipients = [...email.receivedFor, ...email.to].map(emailAddress);
  if (!recipients.includes(inboundAddress)) return { status: "not_addressed" };

  const senderAddress = emailAddress(email.from);
  const [attorney] = senderAddress
    ? await db
        .select({ id: attorneys.id, firmId: attorneys.firmId })
        .from(attorneys)
        .where(eq(attorneys.email, senderAddress))
    : [];
  const comment = messageText(email);
  const subject = subjectLine(email.subject);
  const followUpOf = await originalCitedIn(db, subject);
  const receivedAt = input.now ?? new Date();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // The report and its background work are written together or not at
      // all (docs/adr/0002). A repeated email inserts nothing, so it writes
      // no second job and no second receipt.
      const inserted = await db.transaction(async (tx) => {
        const [report] = await tx
          .insert(reports)
          .values({
            reference: newReference(),
            submissionKey: `inbound-email:${emailId}`,
            source: "email",
            inboundEmailId: emailId,
            emailFrom: senderAddress ?? (subjectLine(email.from).slice(0, MAX_SENDER_CHARS) || null),
            emailSubject: subject || null,
            attorneyId: attorney?.id,
            firmId: attorney?.firmId,
            unknownSender: !attorney,
            followUpOf,
            // No rating: the sender gave none, and none is ever invented.
            comment,
            commentSource: comment === null ? null : "written",
            commentedAt: comment === null ? null : receivedAt,
          })
          .onConflictDoNothing({ target: reports.inboundEmailId })
          .returning();
        if (report) {
          for (const kind of ASSESSMENT_JOB_KINDS) {
            await enqueueJob(tx, { kind, reportId: report.id, now: input.now });
          }
          // Only a known attorney is sent a receipt. An unknown sender gets none.
          if (attorney) await queueReceipt(tx, report.id);
        }
        return report;
      });
      return inserted ? { status: "created", report: inserted } : { status: "duplicate" };
    } catch (error) {
      // A random reference collided with an existing one: draw another.
      if (!isUniqueViolationOn(error, "reports_reference_unique")) throw error;
    }
  }
  throw new Error("Could not save the emailed report. The provider will send the event again.");
}
