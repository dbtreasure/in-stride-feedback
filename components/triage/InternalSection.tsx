"use client";

import { useId, useState, type FormEvent } from "react";
import type { PersonaRole } from "@/lib/db/schema";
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
 * The staff-only part of a triage card: internal upvotes, the escalation and
 * the internal comment thread. None of it is the attorney's, and none of it
 * counts as customer demand, so it sits in a section of its own and says so.
 */
export function InternalSection({
  reference,
  initial,
  viewer,
}: {
  reference: string;
  initial: InternalView;
  /** The staff persona looking at the card. */
  viewer: { personaId: string; role: PersonaRole };
}) {
  const [internal, setInternal] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [reason, setReason] = useState("");
  const commentId = useId();
  const reasonId = useId();
  const base = `/api/inbox/reports/${reference}`;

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
    <section className="triage-card-section internal" aria-label="Internal" data-testid="internal">
      <h3>Internal</h3>
      <p className="hint">
        For triage and product staff. The attorney never sees any of this.
      </p>

      {error && (
        <div className="notice notice-error" role="alert">
          <p>{error}</p>
        </div>
      )}

      <div className="internal-upvotes">
        <button
          type="button"
          className="button"
          aria-pressed={upvoted}
          disabled={busy}
          onClick={() => change(`${base}/upvote`, upvoted ? "DELETE" : "PUT")}
        >
          {upvoted ? "Upvoted" : "Upvote"}
        </button>
        <p>
          <strong data-testid="internal-upvote-tally">
            {upvoteTallyLabel(internal.upvotes.tally)}
          </strong>
          {internal.upvotes.voters.length > 0 && (
            <span data-testid="internal-upvote-voters">
              {" "}
              · {internal.upvotes.voters.map((voter) => voter.name).join(", ")}
            </span>
          )}
          <span className="hint"> Staff support only; customer counts do not change.</span>
        </p>
      </div>

      {internal.escalation && (
        <div className="internal-escalation" data-testid="internal-escalation">
          <p>
            <strong>Escalated for prompt review</strong> by {internal.escalation.requestedBy} ·{" "}
            <time dateTime={internal.escalation.createdAt}>
              {createdLabel(internal.escalation.createdAt)}
            </time>
          </p>
          <p data-testid="internal-escalation-reason">{internal.escalation.reason}</p>
          <p className="hint">The product owner decides the priority.</p>
        </div>
      )}
      {!internal.escalation && mayEscalate && (
        <form className="internal-form" onSubmit={submitEscalation}>
          <label htmlFor={reasonId}>Why should a product owner look promptly?</label>
          <textarea
            id={reasonId}
            rows={2}
            maxLength={MAX_ESCALATION_REASON_CHARS}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button type="submit" className="button" disabled={busy || reason.trim() === ""}>
            Escalate
          </button>
        </form>
      )}

      <h4>Internal comments</h4>
      {internal.comments.length === 0 ? (
        <p className="triage-card-empty">No internal comments yet</p>
      ) : (
        <ol className="internal-thread" data-testid="internal-thread">
          {internal.comments.map((entry) => (
            <li key={entry.id} className="internal-comment" data-role={entry.authorRole}>
              <p className="internal-author">
                <strong>{entry.authorName}</strong>
                <span className="hint">
                  {authorRoleLabel(entry.authorRole)} ·{" "}
                  <time dateTime={entry.createdAt}>{createdLabel(entry.createdAt)}</time>
                </span>
              </p>
              <p className="internal-body">{entry.body}</p>
            </li>
          ))}
        </ol>
      )}
      <form className="internal-form" onSubmit={submitComment}>
        <label htmlFor={commentId}>
          {internal.comments.length === 0 ? "Add an internal comment" : "Reply in this thread"}
        </label>
        <textarea
          id={commentId}
          rows={3}
          maxLength={MAX_INTERNAL_COMMENT_CHARS}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
        />
        <button
          type="submit"
          className="button button-primary"
          disabled={busy || comment.trim() === ""}
        >
          {internal.comments.length === 0 ? "Add comment" : "Reply"}
        </button>
      </form>
    </section>
  );
}
