import type { ReceiptNotSentReason } from "@/lib/db/schema";

/**
 * What a triage card says about a report's receipt. `failed` is a receipt
 * whose sending ran out of attempts; `none` is a report that has no receipt.
 */
export const CARD_RECEIPT_STATES = [
  "none",
  "queued",
  "accepted",
  "delivered",
  "bounced",
  "failed",
  "not_sent",
] as const;
export type CardReceiptState = (typeof CARD_RECEIPT_STATES)[number];

/** The receipt section of a triage card: plain data, already loaded. Staff only. */
export type CardReceipt = {
  state: CardReceiptState;
  /** Why nothing was sent. Null unless the state is `not_sent`. */
  notSentReason: ReceiptNotSentReason | null;
  /** Attempts at handing it to the provider that did not succeed, while it is still queued or once it failed. */
  failedAttempts: number;
  maxAttempts: number;
  /** Why the latest attempt failed. Null when none has. */
  error: string | null;
};

const LABELS: Record<CardReceiptState, string> = {
  none: "No receipt",
  queued: "Queued",
  accepted: "Accepted by provider",
  delivered: "Delivered to mail server",
  bounced: "Bounced",
  failed: "Failed",
  not_sent: "Not sent",
};

export function receiptStateLabel(state: CardReceiptState): string {
  return LABELS[state];
}

const NOT_SENT: Record<ReceiptNotSentReason, string> = {
  no_test_inbox: "No test inbox is configured, so no receipt was sent.",
  no_inbound_address:
    "No address for follow-up email is configured, so no receipt was sent.",
};

/**
 * One plain sentence on what the state means. Nothing here claims more than
 * the provider reported: the furthest a receipt is ever known to get is the
 * recipient's mail server.
 */
export function receiptStateDetail(receipt: CardReceipt): string {
  switch (receipt.state) {
    case "none":
      return "No receipt was queued for this report.";
    case "queued":
      return receipt.failedAttempts > 0
        ? `Attempt ${receipt.failedAttempts} of ${receipt.maxAttempts} to hand the receipt to the email provider did not succeed. It is tried again when the Inbox is next used after the wait.`
        : "The receipt is waiting to be handed to the email provider.";
    case "accepted":
      return "The email provider accepted the receipt for sending. It has not confirmed delivery to the recipient's mail server.";
    case "delivered":
      return "The recipient's mail server accepted the receipt. That is as much as the provider can confirm: whether anyone has seen it is not known.";
    case "bounced":
      return "The recipient's mail server rejected the receipt. It was not delivered.";
    case "failed":
      return `The receipt could not be handed to the email provider in ${receipt.maxAttempts} attempts. Nothing was sent.`;
    case "not_sent":
      return NOT_SENT[receipt.notSentReason ?? "no_test_inbox"];
  }
}
