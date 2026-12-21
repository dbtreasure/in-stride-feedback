import type { ReactNode } from "react";
import type { ReportContext } from "@/lib/inbox/rows";
import { reportTitle, sourceLabel, triageStatusLabel } from "@/lib/inbox/view";
import {
  authorshipLabel,
  commentLabel,
  createdLabel,
  customerLabel,
  firmLabel,
  ratingLabel,
  type TriageCardView,
} from "@/lib/triage/card-view";

/**
 * The triage card: the internal view of one report, laid out as the approved
 * walkthrough lays it out. It leads with the title, the customer, the rating,
 * the attorney's comment and who supplied its wording. Its children follow
 * in the order staff work: tag review, the three context sections, the staff
 * action row and the private discussion. Presentation only: the caller
 * decides who may see it and loads the view.
 */
export function TriageCard({
  card,
  context,
  notice,
  children,
}: {
  card: TriageCardView;
  context: ReportContext;
  /** A quiet line beside the top line, such as "this report changed while open". */
  notice?: ReactNode;
  children?: ReactNode;
}) {
  const headingId = `triage-card-${card.reference}`;
  const authorship = authorshipLabel(card.commentAuthorship);
  const mrr = context.firmMonthlyRecurringRevenueCents;

  return (
    <article className="report" aria-labelledby={headingId} data-testid="triage-card">
      <div>
        <div className="report-cap">
          <div className="cap">
            Report <span data-testid="triage-card-reference">{card.reference}</span> ·{" "}
            {context.source === "email" ? "" : "Esquire · "}
            {sourceLabel(context.source)} ·{" "}
            <span data-testid="triage-card-status">{triageStatusLabel(context.needsTriage)}</span>
          </div>
          {notice}
        </div>
        <h2 id={headingId} data-testid="triage-card-title">
          {reportTitle(context)}
        </h2>
        <span className="dim">
          <span data-testid="triage-card-customer">{customerLabel(card.customerName)}</span> ·{" "}
          <span data-testid="triage-card-firm">{firmLabel(card.firmName)}</span>
          {mrr !== null && <> · {mrr === 0 ? "Trial" : "Paid customer"}</>} ·{" "}
          <time dateTime={card.createdAt}>{createdLabel(card.createdAt)}</time>
        </span>
      </div>

      <div className="quote">
        <b data-testid="triage-card-rating" data-rating={card.rating ?? "none"}>
          {ratingLabel(card.rating)}
        </b>
        {card.comment === null ? (
          <p>
            Rating only · <span data-testid="triage-card-comment">{commentLabel(card.comment)}</span>
          </p>
        ) : (
          <>
            <p className="quoted" data-testid="triage-card-comment">
              {card.comment}
            </p>
            {authorship && <small data-testid="triage-card-authorship">{authorship}</small>}
          </>
        )}
      </div>

      {children}
    </article>
  );
}
