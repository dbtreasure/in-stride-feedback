import type { ReactNode } from "react";
import { ArrivalFocus } from "@/components/inbox/InboxView";
import { EmailSection } from "@/components/inbound/EmailSection";
import type { ReportContext } from "@/lib/inbox/rows";
import { sourceLabel, triageStatusLabel } from "@/lib/inbox/view";
import { reportTitle } from "@/lib/reports/title";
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
  /** The task, account and triage status. Left out where only the card was read. */
  context?: ReportContext;
  /** A quiet line beside the top line, such as "this report changed while open". */
  notice?: ReactNode;
  children?: ReactNode;
}) {
  const headingId = `triage-card-${card.reference}`;
  const authorship = authorshipLabel(card.commentAuthorship, card);
  const mrr = context?.firmMonthlyRecurringRevenueCents ?? null;

  return (
    <article className="report" aria-labelledby={headingId} data-testid="triage-card">
      <div>
        <div className="report-cap">
          <div className="cap">
            Report <span data-testid="triage-card-reference">{card.reference}</span> ·{" "}
            {card.source === "email" ? "" : "Esquire · "}
            <span data-testid="report-source">{sourceLabel(card.source)}</span>
            {context && (
              <>
                {" · "}
                <span data-testid="triage-card-status">
                  {triageStatusLabel(context.needsTriage)}
                </span>
              </>
            )}
          </div>
          {notice}
        </div>
        <ArrivalFocus reference={card.reference} headingId={headingId} />
        <h2 id={headingId} tabIndex={-1} data-testid="triage-card-title">
          {reportTitle({
            comment: card.comment,
            emailSubject: card.emailSubject,
            taskTitle: context?.taskTitle ?? null,
            source: card.source,
            rating: card.rating,
          })}
        </h2>
        <span className="dim">
          <span data-testid="triage-card-customer">{customerLabel(card.customerName)}</span> ·{" "}
          <span data-testid="triage-card-firm">{firmLabel(card.firmName)}</span>
          {mrr !== null && <> · {mrr === 0 ? "Trial" : "Paid customer"}</>} ·{" "}
          <time dateTime={card.createdAt}>{createdLabel(card.createdAt)}</time>
        </span>
        <EmailSection card={card} />
      </div>

      <div className="quote">
        {card.rating === null ? (
          // An emailed report carries no rating: say so plainly, not as a rating.
          <small data-testid="triage-card-rating" data-rating="none">
            {ratingLabel(card.rating)}
          </small>
        ) : (
          <b data-testid="triage-card-rating" data-rating={card.rating}>
            {ratingLabel(card.rating)}
          </b>
        )}
        {card.comment === null ? (
          <p>
            {card.rating !== null && "Rating only · "}
            <span data-testid="triage-card-comment">{commentLabel(card.comment)}</span>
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
