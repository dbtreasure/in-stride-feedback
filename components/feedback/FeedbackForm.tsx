"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ReportRating } from "@/lib/db/schema";
import {
  fetchSavedReport,
  ReportRequestError,
  submitRating,
} from "@/lib/reports/client";
import type { ReportView } from "@/lib/reports/handler";
import { CommentBox, keepFocus } from "./CommentBox";

const RATINGS: { value: ReportRating; label: string }[] = [
  { value: "terrible", label: "Terrible" },
  { value: "not_good", label: "Not good" },
  { value: "fine", label: "Fine" },
  { value: "great", label: "Great" },
];

type State =
  | { name: "loading" }
  | { name: "ready" }
  | { name: "saving"; rating: ReportRating }
  /**
   * `comment`: whether the comment box is on offer (`open`), was sent, or is
   * not offered: the form was dismissed, or the report was saved before this
   * page loaded and may already have its comment.
   */
  | { name: "saved"; report: ReportView; comment: "open" | "sent" | "closed" }
  | { name: "error"; message: string; rating: ReportRating | null };

/** Session storage key holding the submission key of the rating in progress. */
function pendingKeyName(conversationId: string): string {
  return `esquire:feedback-key:${conversationId}`;
}

/**
 * One submission key per rating action, kept until the form is reset, so a
 * retry, a second click or a reload repeats the same submission instead of
 * making a new report.
 */
function submissionKeyFor(conversationId: string): string {
  const name = pendingKeyName(conversationId);
  const existing = window.sessionStorage.getItem(name);
  if (existing) return existing;
  const created = crypto.randomUUID();
  window.sessionStorage.setItem(name, created);
  return created;
}

/**
 * The always-available feedback form: one click saves a rating as a report.
 * It opens and closes only when the attorney asks, also after a reload.
 * The optional comment box opens under the saved rating, with a question
 * for that rating and no suggestion. It never moves focus into or out of the
 * chat and does not touch its draft.
 */
export function FeedbackForm({ conversationId }: { conversationId: string }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ name: "loading" });
  const inFlight = useRef(false);
  // False once this form has been replaced (the conversation changed), so a
  // response that arrives late cannot write into a form nobody is using.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const panelId = useId();
  const headingId = useId();

  // Learn what the server already has for this conversation. The form stays
  // closed: a rating saved before a reload is shown only when the attorney
  // opens the form herself, never by the form opening on its own.
  useEffect(() => {
    let cancelled = false;
    setState({ name: "loading" });
    fetchSavedReport(conversationId)
      .then((report) => {
        if (cancelled) return;
        setState(
          report ? { name: "saved", report, comment: "closed" } : { name: "ready" },
        );
      })
      .catch(() => {
        // Reading the saved state failed; the form still works.
        if (!cancelled) setState({ name: "ready" });
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  async function rate(rating: ReportRating) {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ name: "saving", rating });
    try {
      const report = await submitRating({
        submissionKey: submissionKeyFor(conversationId),
        rating,
        conversationId,
      });
      if (live.current) setState({ name: "saved", report, comment: "open" });
    } catch (error) {
      if (!live.current) return;
      setState({
        name: "error",
        rating,
        message:
          error instanceof ReportRequestError
            ? error.message
            : "Your feedback could not be saved right now. Please try again.",
      });
    } finally {
      inFlight.current = false;
    }
  }

  /** The x: closes the form, discards any unsent comment, keeps the rating. */
  function dismiss() {
    setOpen(false);
    setState((current) =>
      current.name === "saved" && current.comment === "open"
        ? { ...current, comment: "closed" }
        : current,
    );
  }

  function startAnother() {
    window.sessionStorage.removeItem(pendingKeyName(conversationId));
    setState({ name: "ready" });
  }

  const saving = state.name === "saving";
  const choosing =
    state.name === "ready" || state.name === "saving" || state.name === "error";

  return (
    <div className="feedback">
      <button
        type="button"
        className="button feedback-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onMouseDown={keepFocus}
        onClick={() => setOpen((value) => !value)}
      >
        Feedback
      </button>

      {/* Kept mounted while collapsed, so collapsing the form with the
          Feedback button does not lose a comment being written. */}
      <section
        id={panelId}
        className="feedback-panel"
        aria-labelledby={headingId}
        hidden={!open}
      >
        <div className="feedback-panel-head">
          <h2 id={headingId}>How is Esquire working for you?</h2>
          <button
            type="button"
            className="prompt-card-close"
            aria-label="Dismiss feedback form"
            onMouseDown={keepFocus}
            onClick={dismiss}
          >
            ×
          </button>
        </div>

        {state.name === "loading" && <p className="hint">Loading…</p>}

        {choosing && (
          <div className="ratings" role="group" aria-label="Rating">
            {RATINGS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                className="button"
                onMouseDown={keepFocus}
                onClick={() => void rate(value)}
                disabled={saving}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div role="status" aria-live="polite">
          {saving && <p className="hint">Saving your rating…</p>}
          {state.name === "saved" && (
            <>
              <p>
                <strong>
                  {state.comment === "sent"
                    ? "Thanks, we added your comment."
                    : "Thanks, your rating is saved."}
                </strong>
              </p>
              <p className="feedback-saved">
                You rated this{" "}
                <span data-testid="saved-rating">
                  {RATINGS.find((r) => r.value === state.report.rating)?.label}
                </span>
                . Reference{" "}
                <span className="reference" data-testid="report-reference">
                  {state.report.reference}
                </span>
              </p>
            </>
          )}
        </div>

        {state.name === "saved" && state.comment === "open" && (
          <CommentBox
            key={state.report.reference}
            reference={state.report.reference}
            conversationId={conversationId}
            rating={state.report.rating}
            onSent={() => setState({ ...state, comment: "sent" })}
          />
        )}

        {state.name === "error" && (
          <div className="notice notice-error" role="alert">
            <p>
              <strong>Not saved.</strong> {state.message}
            </p>
            {state.rating && (
              <button
                type="button"
                className="button"
                onClick={() => state.rating && void rate(state.rating)}
              >
                Try again
              </button>
            )}
          </div>
        )}

        {state.name === "saved" && (
          <button type="button" className="button button-quiet" onClick={startAnother}>
            Send other feedback
          </button>
        )}
      </section>
    </div>
  );
}
