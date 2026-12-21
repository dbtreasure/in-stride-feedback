import Link from "next/link";
import {
  UNKNOWN_SENDER_LABEL,
  UNKNOWN_SENDER_WARNING,
  createdLabel,
  type TriageCardView,
} from "@/lib/triage/card-view";

/**
 * How an emailed report reached us and the reports it is linked to, in the
 * card's lead: the sender and subject, the unknown-sender warning, the
 * original a follow-up cites and the follow-ups received on an original.
 * Nothing for a report with none of these. The sender and subject are
 * untrusted text and are only ever rendered as text. The links stay inside
 * the Inbox, so its list and filter are as they were on the way back.
 */
export function EmailSection({ card }: { card: TriageCardView }) {
  if (!card.emailFrom && !card.emailSubject && !card.unknownSender && !card.followUpOf && card.followUps.length === 0) {
    return null;
  }
  return (
    <div className="origin" data-testid="report-origin">
      {(card.emailFrom || card.emailSubject) && (
        <div className="dim">
          {card.emailFrom && (
            <>
              From <span data-testid="email-from">{card.emailFrom}</span>
            </>
          )}
          {card.emailFrom && card.emailSubject && " · "}
          {card.emailSubject && (
            <>
              Subject: <span data-testid="email-subject">{card.emailSubject}</span>
            </>
          )}
        </div>
      )}
      {card.unknownSender && (
        <div role="note" data-testid="unknown-sender">
          <b className="urgent">{UNKNOWN_SENDER_LABEL}</b>{" "}
          <span className="dim">{UNKNOWN_SENDER_WARNING}</span>
        </div>
      )}
      {card.followUpOf && (
        <div className="dim" data-testid="follow-up-of">
          Follow-up of{" "}
          <Link href={`/inbox/${card.followUpOf}`} scroll={false}>
            {card.followUpOf}
          </Link>
        </div>
      )}
      {card.followUps.length > 0 && (
        <div className="dim">
          Follow-ups received:{" "}
          <ul className="inline" data-testid="follow-ups">
            {card.followUps.map((followUp) => (
              <li key={followUp.reference}>
                <Link href={`/inbox/${followUp.reference}`} scroll={false}>
                  {followUp.reference}
                </Link>{" "}
                <time dateTime={followUp.createdAt}>{createdLabel(followUp.createdAt)}</time>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
