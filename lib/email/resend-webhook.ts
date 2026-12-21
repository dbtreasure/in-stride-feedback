// Server only. Checks that a webhook request really came from Resend.
//
// UNVERIFIED against the live service. Resend documents its webhooks as signed
// by Svix; this follows Svix's published scheme (the unit test uses Svix's
// documented worked example):
//   - headers `svix-id`, `svix-timestamp` (Unix seconds) and `svix-signature`
//   - the signed content is `${id}.${timestamp}.${rawBody}`
//   - the key is the base64 text after `whsec_` in the signing secret, decoded
//   - the signature is HMAC-SHA256, base64, listed as `v1,<signature>`; the
//     header may list several, separated by spaces
//   - a timestamp more than five minutes from now is refused
import { createHmac, timingSafeEqual } from "node:crypto";

const SECRET_PREFIX = "whsec_";
const TOLERANCE_SECONDS = 5 * 60;

export function verifyResendWebhook(input: {
  /** The webhook's signing secret. Unset or empty refuses everything. */
  secret: string | undefined;
  headers: Headers;
  /** The request body exactly as received. */
  body: string;
  now: Date;
}): boolean {
  const secret = input.secret?.trim() ?? "";
  const encodedKey = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  const key = Buffer.from(encodedKey, "base64");
  if (key.length === 0) return false;

  const id = input.headers.get("svix-id");
  const timestamp = input.headers.get("svix-timestamp");
  const signatures = input.headers.get("svix-signature");
  if (!id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) return false;
  const age = Math.abs(input.now.getTime() / 1000 - Number(timestamp));
  if (age > TOLERANCE_SECONDS) return false;

  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${input.body}`).digest();
  return signatures.split(" ").some((entry) => {
    const [version, signature] = entry.split(",");
    if (version !== "v1" || !signature) return false;
    const given = Buffer.from(signature, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
