// Server only. What the email provider's signed webhook tells us about an
// email it received for us.
//
// The route tests use fixtures constructed from Resend's documentation.
// An `email.received` event gives the received email's id in `data.email_id`
// and carries metadata only, so the message itself is fetched
// through the email reader. Nothing else in the event is used: who sent the
// email and what it says are read from the fetched message.
import type { EmailConfig } from "@/lib/email/config";
import type { EmailReader } from "@/lib/email/reader";
import type { EmailEventHandler } from "@/lib/email/webhook-handler";
import { ingestInboundEmail } from "./ingest";

const MAX_EMAIL_ID_CHARS = 200;

/**
 * Builds the handler for `email.received`. The reader is fetched per event,
 * so a provider that is refused or not configured fails the event (and the
 * provider sends it again) instead of losing the email.
 */
export function createInboundEmailHandler(deps: {
  getReader: () => Promise<EmailReader>;
  getConfig: () => EmailConfig;
}): EmailEventHandler {
  return async ({ db, event, now }) => {
    const emailId = event.data.email_id;
    if (typeof emailId !== "string" || emailId === "" || emailId.length > MAX_EMAIL_ID_CHARS) return;
    const result = await ingestInboundEmail(db, {
      reader: await deps.getReader(),
      inboundAddress: deps.getConfig().inboundAddress,
      emailId,
      now,
    });
    // The provider announced an email it does not have yet: ask for the event again.
    if (result.status === "missing") {
      throw new Error("The received email named by the event could not be found at the provider.");
    }
  };
}
