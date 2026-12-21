import { receiptStateDetail, receiptStateLabel, type CardReceipt } from "@/lib/receipts/view";
import "./receipt.css";

/**
 * The receipt section of a triage card: how far the report's one thank-you
 * email has got. Staff only; the caller decides who may see it and loads the
 * view (`getCardReceipt`). It reports what the provider reported and no more.
 */
export function ReceiptSection({ receipt }: { receipt: CardReceipt | null }) {
  if (receipt === null) {
    return (
      <section className="triage-card-section receipt" aria-label="Receipt" data-testid="receipt">
        <h3>Receipt</h3>
        <p className="hint" role="alert">
          The receipt&apos;s state could not be loaded right now. Reload to try again.
        </p>
      </section>
    );
  }
  return (
    <section
      className="triage-card-section receipt"
      aria-label="Receipt"
      data-testid="receipt"
      data-state={receipt.state}
    >
      <h3>Receipt</h3>
      <p className="receipt-line">
        <strong className="receipt-state" data-testid="receipt-state">
          {receiptStateLabel(receipt.state)}
        </strong>
        <span className="hint" data-testid="receipt-detail">
          {receiptStateDetail(receipt)}
        </span>
      </p>
      {receipt.error && (
        <p className="hint" data-testid="receipt-error">
          Last error: {receipt.error}
        </p>
      )}
      <p className="hint">
        The receipt carries the reference and a follow-up link, never the feedback. In this demo
        it is only ever sent to the configured test address.
      </p>
    </section>
  );
}
