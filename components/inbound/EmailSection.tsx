import Link from "next/link";
import {
  UNKNOWN_SENDER_LABEL,
  UNKNOWN_SENDER_WARNING,
  createdLabel,
  sourceLabel,
  type TriageCardView,
} from "@/lib/triage/card-view";

/**
 * How a report reached us, and the reports it is linked to: its source, the
 * sender and subject of an emailed report, the unknown-sender warning, the
 * original a follow-up cites and the follow-ups received on an original.
 * Plain data from the card view; the sender and subject are untrusted text
 * and are only ever rendered as text. Placeholder presentation: the Inbox
 * design owns how this finally looks.
 */
export function EmailSection({ card }: { card: TriageCardView }) {
  return (
    <section className="triage-card-section" aria-label="Source" data-testid="report-origin">
      <h3>Source</h3>
      <p>
        <strong data-testid="report-source">{sourceLabel(card.source)}</strong>
        {card.emailFrom && (
          <>
            {" "}
            <span className="hint">
              from <span data-testid="email-from">{card.emailFrom}</span>
            </span>
          </>
        )}
      </p>
      {card.emailSubject && (
        <p className="hint">
          Subject: <span data-testid="email-subject">{card.emailSubject}</span>
        </p>
      )}
      {card.unknownSender && (
        <p role="note" data-testid="unknown-sender">
          <strong>{UNKNOWN_SENDER_LABEL}</strong> <span className="hint">{UNKNOWN_SENDER_WARNING}</span>
        </p>
      )}
      {card.followUpOf && (
        <p data-testid="follow-up-of">
          Follow-up of <Link href={`/inbox/${card.followUpOf}`}>{card.followUpOf}</Link>
        </p>
      )}
      {card.followUps.length > 0 && (
        <>
          <p className="hint">Follow-ups received on this report</p>
          <ul data-testid="follow-ups">
            {card.followUps.map((followUp) => (
              <li key={followUp.reference}>
                <Link href={`/inbox/${followUp.reference}`}>{followUp.reference}</Link>{" "}
                <time className="hint" dateTime={followUp.createdAt}>
                  {createdLabel(followUp.createdAt)}
                </time>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
