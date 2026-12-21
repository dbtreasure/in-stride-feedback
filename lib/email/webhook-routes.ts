// Server only. The email webhook as the app serves it.
import { getDb } from "@/lib/db/client";
import { appEmailEventHandlers } from "./webhook-events";
import { createEmailWebhookHandler } from "./webhook-handler";

export const emailWebhook = createEmailWebhookHandler({
  getSecret: () => process.env.RESEND_WEBHOOK_SECRET,
  getDb,
  handlers: appEmailEventHandlers(),
});
