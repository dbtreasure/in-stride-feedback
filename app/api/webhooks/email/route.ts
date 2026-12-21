import { emailWebhook } from "@/lib/email/webhook-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The email provider's webhook. This is the only route outside the access
 * gate (docs/adr/0003): it checks the provider's signature instead, and its
 * answers never have a body.
 */
export const POST = emailWebhook;
