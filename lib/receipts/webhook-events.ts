// Server only. What the email provider's signed webhook tells us about a
// receipt. These handlers are the only code that marks one delivered or bounced.
import type { EmailEventHandler, EmailEventHandlers } from "@/lib/email/webhook-handler";
import { receiptAcceptancePending, recordProviderOutcome } from "./store";

function outcome(reported: "delivered" | "bounced"): EmailEventHandler {
  return async ({ db, event, now }) => {
    const providerEmailId = event.data.email_id;
    if (typeof providerEmailId !== "string" || providerEmailId === "") return;
    if (await receiptAcceptancePending(db, providerEmailId, now)) {
      throw new Error("The receipt may still be awaiting its provider ID. Retry this event.");
    }
    await recordProviderOutcome(db, { providerEmailId, outcome: reported, now });
  };
}

export const receiptEventHandlers: EmailEventHandlers = {
  "email.delivered": outcome("delivered"),
  "email.bounced": outcome("bounced"),
};
