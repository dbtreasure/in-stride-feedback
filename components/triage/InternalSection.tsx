"use client";

import { useId, useRef, useState, type FormEvent } from "react";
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
  const [asking, setAsking] = useState(false);
  /** Which of the two small panels is open: who upvoted, or why review is urgent. */
  const [shown, setShown] = useState<"voters" | "urgency" | null>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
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
    if (await change(`${base}/escalation`, "POST", { reason })) {
      setReason("");
      setAsking(false);
    }
  }

  const voters = internal.upvotes.voters;
  const escalation = internal.escalation;

  return (
    <section className="internal" aria-label="Internal" data-testid="internal">
      {error && (
        <div className="notice-box" role="alert">
          {error}
        </div>
      )}

      <div className="bar rule">
        <div className="people" data-show={shown === "voters" ? "yes" : "no"}>
          <button
            type="button"
            className="vote"
            aria-pressed={upvoted}
            disabled={busy}
            onClick={() => change(`${base}/upvote`, upvoted ? "DELETE" : "PUT")}
          >
            <span aria-hidden="true">{upvoted ? "✓ " : "↑ "}</span>
            {upvoted ? "Upvoted" : "Upvote"}
          </button>
          <button
            type="button"
            aria-expanded={shown === "voters"}
            aria-label={`Show internal voters, ${upvoteTallyLabel(internal.upvotes.tally)}`}
            onClick={() => setShown(shown === "voters" ? null : "voters")}
          >
            {internal.upvotes.tally} staff
          </button>
          <div className="fly">
            <b data-testid="internal-upvote-tally">{upvoteTallyLabel(internal.upvotes.tally)}</b>
            <div data-testid={voters.length > 0 ? "internal-upvote-voters" : undefined}>
              {voters.map((voter) => (
                <div key={voter.personaId} className="person">
                  <Avatar name={voter.name} />
                  {voter.name}
                </div>
              ))}
              {voters.length === 0 && <div>No votes yet</div>}
            </div>
            <div>Staff support, not customer demand</div>
          </div>
        </div>

        {escalation && (
          <div
            className="people urgency"
            data-show={shown === "urgency" ? "yes" : "no"}
            data-testid="internal-escalation"
          >
            <button
              type="button"
              className="notice"
              aria-expanded={shown === "urgency"}
              onClick={() => setShown(shown === "urgency" ? null : "urgency")}
            >
              Urgent review · {escalation.requestedBy}
            </button>
            <div className="fly">
              <b>Requested by {escalation.requestedBy}</b>
              <div data-testid="internal-escalation-reason">{escalation.reason}</div>
              <div>
                <time dateTime={escalation.createdAt}>{createdLabel(escalation.createdAt)}</time> ·
                The product owner decides the priority.
              </div>
            </div>
          </div>
        )}
        {!escalation && mayEscalate && (
          <button
            type="button"
            aria-expanded={asking}
            onClick={() => {
              setAsking(true);
              // The reason field is the next thing to do: put the caret in it.
              requestAnimationFrame(() => reasonField.current?.focus());
            }}
          >
            Request urgent product review
          </button>
        )}
      </div>

      {asking && !escalation && mayEscalate && (
        <form onSubmit={submitEscalation}>
          <label htmlFor={reasonId}>Why does this need urgent review?</label>
          <textarea
            id={reasonId}
            ref={reasonField}
            rows={2}
            maxLength={MAX_ESCALATION_REASON_CHARS}
            placeholder="Describe the customer risk…"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <div className="bar">
            <button type="submit" className="primary" disabled={busy || reason.trim() === ""}>
              Send to product owner
            </button>
            <button
              type="button"
              onClick={() => {
                setAsking(false);
                setReason("");
              }}
            >
              Cancel
            </button>
          </div>
          <small>No Linear issue will be created.</small>
        </form>
      )}

      <div className="rule">
        <h3>Private discussion · {internal.comments.length}</h3>
        {internal.comments.length === 0 ? (
          <div className="visually-hidden">No internal comments yet</div>
        ) : (
          <ol data-testid="internal-thread">
            {internal.comments.map((entry) => (
              <li key={entry.id} className="message" data-role={entry.authorRole}>
                <Avatar name={entry.authorName} />
                <div className="copy">
                  <div className="tagline">
                    <b>{entry.authorName}</b>
                    <small>
                      {authorRoleLabel(entry.authorRole)} ·{" "}
                      <time dateTime={entry.createdAt}>{createdLabel(entry.createdAt)}</time>
                    </small>
                  </div>
                  <p>{entry.body}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
        <form onSubmit={submitComment}>
          <textarea
            rows={2}
            maxLength={MAX_INTERNAL_COMMENT_CHARS}
            aria-label={
              internal.comments.length === 0 ? "Add an internal comment" : "Reply in this thread"
            }
            placeholder="Leave a note for the product team…"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="bar">
            <button type="submit" disabled={busy || comment.trim() === ""}>
              Add private comment
            </button>
            <small>Visible to staff only</small>
          </div>
        </form>
      </div>
    </section>
  );
}

/** A person's initials in a circle, as the walkthrough shows staff. */
function Avatar({ name }: { name: string }) {
  const words = name.trim().split(/\s+/);
  const initials = `${words[0]?.[0] ?? ""}${words.length > 1 ? (words.at(-1)?.[0] ?? "") : ""}`;
  return (
    <span className="avatar" aria-hidden="true">
      {initials.toUpperCase()}
    </span>
  );
}
