// For tests and the browser checks only: signs a webhook body the way the
// provider does (see resend-webhook.ts), with a secret that is not a secret.
import { createHmac, randomUUID } from "node:crypto";

export function signedWebhookHeaders(input: {
  secret: string;
  body: string;
  now?: Date;
  id?: string;
}): Record<string, string> {
  const id = input.id ?? `msg_${randomUUID()}`;
  const timestamp = String(Math.floor((input.now ?? new Date()).getTime() / 1000));
  const key = Buffer.from(input.secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${input.body}`)
    .digest("base64");
  return {
    "content-type": "application/json",
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${signature}`,
  };
}
