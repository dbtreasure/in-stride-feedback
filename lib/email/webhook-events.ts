// Server only. Every type of email provider event the app acts on, with its
// handler. To act on another type: write its handler beside the code it
// belongs to and list it here. The route and the signature check need no
// change. An event of a type not listed is acknowledged and ignored.
import { createInboundEmailHandler } from "@/lib/inbound/webhook-events";
import { receiptEventHandlers } from "@/lib/receipts/webhook-events";
import { getEmailConfig } from "./config";
import { getEmailReader } from "./providers";
import type { EmailEventHandlers } from "./webhook-handler";

type Env = Readonly<Record<string, string | undefined>>;

export function appEmailEventHandlers(env: Env = process.env): EmailEventHandlers {
  return {
    ...receiptEventHandlers,
    "email.received": createInboundEmailHandler({
      getReader: () => getEmailReader(env),
      getConfig: () => getEmailConfig(env),
    }),
  };
}
