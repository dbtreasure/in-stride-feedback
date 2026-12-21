import type { ReactNode } from "react";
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
 * The triage card: the internal view of one report. It leads with the
 * customer, firm, rating, comment and who supplied the wording, then shows
 * the conversation excerpt and the reason Esquire asked. Presentation only:
 * the caller decides who may see it and loads the view.
 */
export function TriageCard({
  card,
  children,
}: {
  card: TriageCardView;
  /**
   * Sections later work adds below the report's source context: tags, job
   * state, feedback group, internal comments and upvotes.
   */
  children?: ReactNode;
}) {
  const headingId = `triage-card-${card.reference}`;
  const authorship = authorshipLabel(card.commentAuthorship);
  const why = whyEsquireAsked(card.trigger);

  return (
    <article className="triage-card" aria-labelledby={headingId} data-testid="triage-card">
      <header className="triage-card-head">
        <p className="hint">
          Report{" "}
          <span className="reference" data-testid="triage-card-reference">
            {card.reference}
          </span>{" "}
          · <time dateTime={card.createdAt}>{createdLabel(card.createdAt)}</time>
        </p>
        <h2 id={headingId}>
          <span data-testid="triage-card-customer">{customerLabel(card.customerName)}</span>
          <span className="triage-card-firm" data-testid="triage-card-firm">
            {firmLabel(card.firmName)}
          </span>
        </h2>
        <p className="triage-card-rating">
          <span className="hint">Rating</span>{" "}
          <strong data-testid="triage-card-rating" data-rating={card.rating ?? "none"}>
            {ratingLabel(card.rating)}
          </strong>
        </p>
      </header>

      <section className="triage-card-comment" aria-label="Comment">
        {card.comment === null ? (
          <p className="triage-card-empty" data-testid="triage-card-comment">
            {commentLabel(card.comment)}
          </p>
        ) : (
          <>
            <blockquote data-testid="triage-card-comment">{card.comment}</blockquote>
            {authorship && (
              <p className="hint" data-testid="triage-card-authorship">
                {authorship}
              </p>
            )}
          </>
        )}
      </section>

      <section className="triage-card-section" aria-label="Conversation excerpt">
        <h3>Conversation excerpt</h3>
        {card.excerpt.length === 0 ? (
          <p className="triage-card-empty">No conversation with this report</p>
        ) : (
          <ol className="triage-card-excerpt" data-testid="triage-card-excerpt">
            {card.excerpt.map((message) => (
              <li
                key={message.id}
                className={
                  message.earnedPrompt
                    ? "triage-card-message triage-card-message-earned"
                    : "triage-card-message"
                }
                data-role={message.role}
              >
                <p className="triage-card-speaker">
                  <strong>{roleLabel(message.role)}</strong>
                  {message.earnedPrompt && (
                    <span className="triage-card-mark" data-testid="triage-card-earned-prompt">
                      Earned the feedback prompt
                    </span>
                  )}
                </p>
                <p className="triage-card-content">{message.content}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="triage-card-section" aria-label="Why Esquire asked">
        <h3>Why Esquire asked</h3>
        {why.outcome && (
          <p>
            <strong data-testid="triage-card-trigger-outcome">{why.outcome}</strong>
          </p>
        )}
        <p data-testid="triage-card-trigger-reason">{why.reason}</p>
      </section>

      {children}
    </article>
  );
}
