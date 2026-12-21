// Server only. The real adapter for reading a received email: one HTTP call
// to Resend.
//
// UNVERIFIED against the live service: this has only ever run against a
// stubbed fetch, and the fixture it is tested with was constructed from
// Resend's documentation, not captured. What it assumes about Resend's API:
//   - a received email is read with
//     `GET https://api.resend.com/emails/receiving/<email id>`
//   - the key goes in `Authorization: Bearer <key>`
//   - success is a 2xx answer whose JSON has `id`, `from` (text), `to` (a list
//     of text), `subject`, and `text` and `html` (each text or null)
//   - `received_for` lists the addresses of ours the email was delivered for;
//     when it is absent the `to` list is all there is to go on
//   - an email the account does not have is answered 404
import type { EmailReader, ReceivedEmail } from "./reader";

const RECEIVED_URL = "https://api.resend.com/emails/receiving";
const TIMEOUT_MS = 15_000;

/** Only an id that is safe as one URL path segment is ever put in the URL. */
const EMAIL_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

const textList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function createResendReader(config: {
  apiKey: string;
  /** For tests. The global fetch when left out. */
  fetch?: typeof fetch;
}): EmailReader {
  const doFetch = config.fetch ?? fetch;
  return {
    async getReceivedEmail(emailId: string): Promise<ReceivedEmail | null> {
      if (!EMAIL_ID_PATTERN.test(emailId)) return null;
      let response: Response;
      try {
        response = await doFetch(`${RECEIVED_URL}/${emailId}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${config.apiKey}` },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        // The cause is left out: it can carry the request, and so the key.
        throw new Error("Resend could not be reached.");
      }
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Resend did not return the received email (${response.status}).`);
      const answer: unknown = await response.json().catch(() => null);
      if (typeof answer !== "object" || answer === null) {
        throw new Error("Resend's answer was not a received email.");
      }
      const email = answer as Record<string, unknown>;
      if (email.id !== emailId || typeof email.from !== "string") {
        throw new Error("Resend's answer was not the received email asked for.");
      }
      return {
        emailId,
        from: email.from,
        to: textList(email.to),
        receivedFor: textList(email.received_for),
        subject: textOrNull(email.subject) ?? "",
        text: textOrNull(email.text),
        html: textOrNull(email.html),
      };
    },
  };
}
