/** One plain email to one recipient. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /**
   * Names the thing being sent, so the provider sends it once however often
   * the send is repeated.
   */
  idempotencyKey: string;
}

export interface EmailAccepted {
  /** The provider's id for the email. Its webhook events name the email by it. */
  providerEmailId: string;
}

/**
 * The seam for the email provider. The app has a real adapter (Resend) and a
 * controllable fake. Resolving means the provider accepted the email for
 * sending, never that it was delivered. Throwing means it did not accept it.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<EmailAccepted>;
}
