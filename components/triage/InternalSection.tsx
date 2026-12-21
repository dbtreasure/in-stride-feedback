"use client";

import { useId, useState, type FormEvent } from "react";
import type { PersonaRole } from "@/lib/db/schema";
import { announceOwnChange } from "@/lib/inbox/own-change";
import {
  authorRoleLabel,
  createdLabel,
  upvoteTallyLabel,
  type InternalView,
} from "@/lib/triage/card-view";
import {
  ESCALATING_ROLES,
  MAX_ESCALATION_REASON_CHARS,
  MAX_INTERNAL_COMMENT_CHARS,
} from "@/lib/triage/internal-rules";

type Sent = { internal: InternalView } | { error: string };

const FAILED = "That could not be saved right now. Please try again.";

async function send(url: string, method: string, body?: unknown): Promise<Sent> {
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const answer = (await response.json()) as {
      internal?: InternalView;
      error?: { message?: string };
    };
    if (response.ok && answer.internal) return { internal: answer.internal };
    return { error: answer.error?.message ?? FAILED };
  } catch {
    return { error: FAILED };
  }
}

/**
 * The private activity on a triage card: internal upvotes, the request for
 * urgent review and the internal comment thread. None of it is the
 * attorney's, and none of it counts as customer demand, so it sits in a
 * section of its own, below the context, and says so.
 */
export function InternalSection({
  reference,
  initial,
  viewer,
}: {
  reference: string;
  /** The internal material as the server last read it. A newer read replaces what is shown. */
  initial: InternalView;
  /** The staff persona looking at the card. */
  viewer: { personaId: string; role: PersonaRole };
}) {
  const [internal, setInternal] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [reason, setReason] = useState("");
  const commentId = useId();
  const reasonId = useId();
  const base = `/api/inbox/reports/${reference}`;

  // The server read the card again (it changed while open): show that. What
  // is being typed is kept apart and stays.
  if (initial !== seen) {
    setSeen(initial);
    setInternal(initial);
  }

  const upvoted = internal.upvotes.voters.some((voter) => voter.personaId === viewer.personaId);
  const mayEscalate = ESCALATING_ROLES.includes(viewer.role);

  /** Sends one change and shows the card's internal material as the server now has it. */
  async function change(url: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    const sent = await send(url, method, body);
    setBusy(false);
    if ("error" in sent) {
      setError(sent.error);
      return false;
    }
    setInternal(sent.internal);
    announceOwnChange();
    return true;
  }

  async function submitComment(event: FormEvent) {
    event.preventDefault();
    if (await change(`${base}/internal-comments`, "POST", { body: comment })) setComment("");
  }

  async function submitEscalation(event: FormEvent) {
    event.preventDefault();
    if (await change(`${base}/escalation`, "POST", { reason })) setReason("");
  }

  return (
    <section className="internal" aria-label="Internal" data-testid="internal">
      {error && (
        <div className="notice notice-error" role="alert">
          <p>{error}</p>
        </div>
      )}

      <div className="internal-bar">
        <button
          type="button"
          className="internal-vote"
          aria-pressed={upvoted}
          disabled={busy}
          onClick={() => change(`${base}/upvote`, upvoted ? "DELETE" : "PUT")}
        >
          <span aria-hidden="true">{upvoted ? "✓ " : "↑ "}</span>
          {upvoted ? "Upvoted" : "Upvote"}
        </button>
        <p className="dim">
          <b data-testid="internal-upvote-tally">{upvoteTallyLabel(internal.upvotes.tally)}</b>
          {internal.upvotes.voters.length > 0 && (
            <span data-testid="internal-upvote-voters">
              {" "}
              · {internal.upvotes.voters.map((voter) => voter.name).join(", ")}
            </span>
          )}
          <span> · Staff support, not customer demand</span>
        </p>
      </div>

      {internal.escalation && (
        <div className="internal-escalation" data-testid="internal-escalation">
          <p>
            <b className="stride-urgent">Urgent review requested</b>{" "}
            <span className="dim">
              by {internal.escalation.requestedBy} ·{" "}
              <time dateTime={internal.escalation.createdAt}>
                {createdLabel(internal.escalation.createdAt)}
              </time>
            </span>
          </p>
          <p data-testid="internal-escalation-reason">{internal.escalation.reason}</p>
          <p className="dim">The product owner decides the priority.</p>
        </div>
      )}
      {!internal.escalation && mayEscalate && (
        <details className="internal-request" open={reason !== "" || undefined}>
          <summary>Request urgent product review</summary>
          <form onSubmit={submitEscalation}>
            <label htmlFor={reasonId}>Why should a product owner look promptly?</label>
            <textarea
              id={reasonId}
              rows={2}
              maxLength={MAX_ESCALATION_REASON_CHARS}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <div className="internal-bar">
              <button type="submit" className="primary" disabled={busy || reason.trim() === ""}>
                Escalate
              </button>
              <small>Asks for attention. It sets no priority.</small>
            </div>
          </form>
        </details>
      )}

      <div className="internal-discussion">
        <h3>Private discussion · {internal.comments.length}</h3>
        {internal.comments.length === 0 ? (
          <p className="dim">No internal comments yet</p>
        ) : (
          <ol className="internal-thread" data-testid="internal-thread">
            {internal.comments.map((entry) => (
              <li key={entry.id} data-role={entry.authorRole}>
                <p>
                  <b>{entry.authorName}</b>{" "}
                  <small>
                    {authorRoleLabel(entry.authorRole)} ·{" "}
                    <time dateTime={entry.createdAt}>{createdLabel(entry.createdAt)}</time>
                  </small>
                </p>
                <p className="internal-body">{entry.body}</p>
              </li>
            ))}
          </ol>
        )}
        <form onSubmit={submitComment}>
          <label htmlFor={commentId} className="visually-hidden">
            {internal.comments.length === 0 ? "Add an internal comment" : "Reply in this thread"}
          </label>
          <textarea
            id={commentId}
            rows={2}
            maxLength={MAX_INTERNAL_COMMENT_CHARS}
            placeholder="Leave a note for the product team…"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="internal-bar">
            <button type="submit" disabled={busy || comment.trim() === ""}>
              {internal.comments.length === 0 ? "Add comment" : "Reply"}
            </button>
            <small>Visible to staff only</small>
          </div>
        </form>
      </div>
    </section>
  );
}
