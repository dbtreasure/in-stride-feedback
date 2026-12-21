/**
 * An email the provider received for us, as its API returns it. Every field
 * is untrusted text written by whoever sent the email.
 */
export interface ReceivedEmail {
  /** The provider's id for the received email. */
  emailId: string;
  /** The From header as received, such as `Maya Chen <maya@firm.example>`. */
  from: string;
  /** The To header's addresses. */
  to: string[];
  /** The addresses of ours the email was actually delivered for. */
  receivedFor: string[];
  subject: string;
  /** The plain-text body, or null when the email had none. */
  text: string | null;
  /** The HTML body, or null. Never rendered: see lib/inbound/text.ts. */
  html: string | null;
}

/**
 * The seam for reading received email. The provider's webhook says only that
 * an email arrived; the message itself is fetched here. The app has a real
 * adapter (Resend) and a controllable fake.
 *
 * Resolves null when the provider has no email with that id. Throws when the
 * provider could not be asked.
 */
export interface EmailReader {
  getReceivedEmail(emailId: string): Promise<ReceivedEmail | null>;
}
