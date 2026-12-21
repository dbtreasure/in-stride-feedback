// Server only. What the email provider's signed webhook tells us about a
// receipt. These handlers are the only code that marks one delivered or bounced.
//
// UNVERIFIED against the live service. Assumed of Resend's events: the types
// are `email.delivered` and `email.bounced`, and `data.email_id` is the id
// the send call returned.
import type { EmailEventHandler, EmailEventHandlers } from "@/lib/email/webhook-handler";
import { recordProviderOutcome } from "./store";

function outcome(reported: "delivered" | "bounced"): EmailEventHandler {
  return async ({ db, event, now }) => {
    const providerEmailId = event.data.email_id;
    if (typeof providerEmailId !== "string" || providerEmailId === "") return;
    await recordProviderOutcome(db, { providerEmailId, outcome: reported, now });
  };
}

export const receiptEventHandlers: EmailEventHandlers = {
  "email.delivered": outcome("delivered"),
  "email.bounced": outcome("bounced"),
};
