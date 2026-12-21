// Server only. Every type of email provider event the app acts on, with its
// handler. To act on another type: write its handler beside the code it
// belongs to and list it here. The route and the signature check need no
// change. An event of a type not listed is acknowledged and ignored.
import { receiptEventHandlers } from "@/lib/receipts/webhook-events";
import type { EmailEventHandlers } from "./webhook-handler";

export function appEmailEventHandlers(): EmailEventHandlers {
  return {
    ...receiptEventHandlers,
  };
}
