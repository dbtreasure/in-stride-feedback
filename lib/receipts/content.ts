/**
 * The words of a receipt (see GLOSSARY.md): thanks, the report's reference and
 * a link that starts an email citing it. It is built from the reference and
 * the address to write to and nothing else, so it cannot repeat the
 * attorney's feedback or carry anything internal.
 */
export interface ReceiptContent {
  subject: string;
  text: string;
  html: string;
}

/** The subject of the email the follow-up link starts. It cites the reference. */
export function followUpSubject(reference: string): string {
  return `Follow-up on ${reference}`;
}

export function followUpLink(reference: string, inboundAddress: string): string {
  return `mailto:${inboundAddress}?subject=${encodeURIComponent(followUpSubject(reference))}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildReceipt(input: { reference: string; inboundAddress: string }): ReceiptContent {
  const { reference, inboundAddress } = input;
  const link = followUpLink(reference, inboundAddress);
  return {
    subject: `Thank you for your feedback (${reference})`,
    text: [
      "Thank you for your feedback on Esquire.",
      `Your reference is ${reference}.`,
      `To follow up, email ${inboundAddress} and cite the reference in the subject: ${link}`,
    ].join("\n\n"),
    html: [
      "<p>Thank you for your feedback on Esquire.</p>",
      `<p>Your reference is <strong>${escapeHtml(reference)}</strong>.</p>`,
      `<p><a href="${escapeHtml(link)}">Email us about ${escapeHtml(reference)}</a> to follow up.</p>`,
    ].join("\n"),
  };
}
