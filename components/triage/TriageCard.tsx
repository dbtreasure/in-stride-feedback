import type { ReactNode } from "react";
import type { ReportContext } from "@/lib/inbox/rows";
import {
  accountLabel,
  reportTitle,
  sourceLabel,
  triageStatusLabel,
  whatHappened,
} from "@/lib/inbox/view";
import {
  authorshipLabel,
  commentLabel,
  createdLabel,
  customerLabel,
  firmLabel,
  ratingLabel,
  roleLabel,
  whyEsquireAsked,
  type TriageCardView,
} from "@/lib/triage/card-view";

/**
 * The triage card: the internal view of one report. It leads with the title,
 * customer, rating, the attorney's comment and who supplied its wording. Its
 * children follow in the order staff work: tag review first, then the
 * context (`TriageContext`), then private activity. Presentation only: the
 * caller decides who may see it and loads the view.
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
  const account = accountLabel(context.firmMonthlyRecurringRevenueCents);

  return (
    <article className="triage-card" aria-labelledby={headingId} data-testid="triage-card">
      <header>
        <div className="triage-card-top">
          <p className="cap">
            Report{" "}
            <span className="triage-card-reference" data-testid="triage-card-reference">
              {card.reference}
            </span>{" "}
            · {sourceLabel(context.source)} ·{" "}
            <span data-testid="triage-card-status">{triageStatusLabel(context.needsTriage)}</span>
          </p>
          {notice}
        </div>
        <h2 id={headingId} data-testid="triage-card-title">
          {reportTitle(context)}
        </h2>
        <p className="dim">
          <span data-testid="triage-card-customer">{customerLabel(card.customerName)}</span> ·{" "}
          <span data-testid="triage-card-firm">{firmLabel(card.firmName)}</span>
          {account && <> · {account}</>} ·{" "}
          <time dateTime={card.createdAt}>{createdLabel(card.createdAt)}</time>
        </p>
      </header>

      <section className="triage-quote" aria-label="Rating and comment">
        <b data-testid="triage-card-rating" data-rating={card.rating ?? "none"}>
          {ratingLabel(card.rating)}
        </b>
        {card.comment === null ? (
          <p className="triage-quote-none" data-testid="triage-card-comment">
            {commentLabel(card.comment)}
          </p>
        ) : (
          <>
            <blockquote data-testid="triage-card-comment">{card.comment}</blockquote>
            {authorship && <small data-testid="triage-card-authorship">{authorship}</small>}
          </>
        )}
      </section>

      {children}
    </article>
  );
}

/**
 * The card's context, kept short: what happened, why Esquire asked and who
 * the customer is. Everything here was recorded; nothing is inferred. The
 * conversation itself waits behind a disclosure.
 */
export function TriageContext({
  card,
  context,
}: {
  card: TriageCardView;
  context: ReportContext;
}) {
  const why = whyEsquireAsked(card.trigger);
  const account = accountLabel(context.firmMonthlyRecurringRevenueCents);

  return (
    <div className="triage-context" data-testid="triage-context">
      <section className="triage-source" aria-label="What happened">
        <h3>What happened</h3>
        <p data-testid="triage-card-what-happened">
          {whatHappened({
            source: context.source,
            taskTitle: context.taskTitle,
            customerName: card.customerName,
            rating: card.rating,
          })}
        </p>
        {card.excerpt.length === 0 ? (
          <p className="dim">No conversation with this report</p>
        ) : (
          <details className="triage-transcript" data-testid="triage-card-transcript">
            <summary>
              Show conversation · {card.excerpt.length}{" "}
              {card.excerpt.length === 1 ? "message" : "messages"}
            </summary>
            <ol className="triage-excerpt" data-testid="triage-card-excerpt">
              {card.excerpt.map((message) => (
                <li
                  key={message.id}
                  data-role={message.role}
                  data-earned={message.earnedPrompt || undefined}
                >
                  <p className="triage-speaker">
                    <b>{roleLabel(message.role)}</b>
                    {message.earnedPrompt && (
                      <span className="label" data-testid="triage-card-earned-prompt">
                        Earned the feedback prompt
                      </span>
                    )}
                  </p>
                  <p className="triage-content">{message.content}</p>
                </li>
              ))}
            </ol>
          </details>
        )}
      </section>

      <section className="triage-source" aria-label="Why Esquire asked">
        <h3>Why Esquire asked</h3>
        <p>
          {why.outcome && (
            <>
              <b data-testid="triage-card-trigger-outcome">{why.outcome}</b>.{" "}
            </>
          )}
          <span data-testid="triage-card-trigger-reason">{why.reason}</span>
        </p>
      </section>

      <section className="triage-source" aria-label="Who they are">
        <h3>Who they are</h3>
        {card.customerName === null && card.firmName === null ? (
          <p data-testid="triage-card-who">Not attributed to an attorney or a firm.</p>
        ) : (
          <p data-testid="triage-card-who">
            {customerLabel(card.customerName)} · {firmLabel(card.firmName)}
            {account && <> · Account: {account}</>}
          </p>
        )}
      </section>
    </div>
  );
}
