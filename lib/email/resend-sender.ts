// Server only. The real email adapter: one HTTP call to Resend.
//
// UNVERIFIED against the live service: this has only ever run against a
// stubbed fetch. What it assumes about Resend's API:
//   - sending is `POST https://api.resend.com/emails` with a JSON body of
//     `from`, `to` (a list), `subject`, `text` and `html`
//   - the key goes in `Authorization: Bearer <key>`
//   - an `Idempotency-Key` header makes a repeated send return the first
//     answer without sending again (for 24 hours)
//   - success is a 2xx answer whose JSON has the email's `id`
//   - an error answer is JSON with a `name`
//   - without a verified domain the sender must be `onboarding@resend.dev`
//     and the only reachable recipient is the account's own address
import type { EmailAccepted, EmailMessage, EmailSender } from "./sender";

const SEND_URL = "https://api.resend.com/emails";
const FROM = "Esquire Feedback <onboarding@resend.dev>";
const TIMEOUT_MS = 15_000;

export function createResendSender(config: {
  apiKey: string;
  /** For tests. The global fetch when left out. */
  fetch?: typeof fetch;
}): EmailSender {
  const doFetch = config.fetch ?? fetch;
  return {
    async send(message: EmailMessage): Promise<EmailAccepted> {
      let response: Response;
      try {
        response = await doFetch(SEND_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": message.idempotencyKey,
          },
          body: JSON.stringify({
            from: FROM,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            html: message.html,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        // The cause is left out: it can carry the request, and so the key.
        throw new Error("Resend could not be reached.");
      }
      const answer: unknown = await response.json().catch(() => null);
      const field = (name: string) =>
        typeof answer === "object" && answer !== null && name in answer
          ? (answer as Record<string, unknown>)[name]
          : undefined;
      if (!response.ok) {
        const name = field("name");
        const detail = typeof name === "string" && /^[a-z_]{1,60}$/.test(name) ? ` ${name}` : "";
        throw new Error(`Resend did not accept the email (${response.status}${detail}).`);
      }
      const id = field("id");
      if (typeof id !== "string" || id === "") {
        throw new Error("Resend's answer carried no email id.");
      }
      return { providerEmailId: id };
    },
  };
}
