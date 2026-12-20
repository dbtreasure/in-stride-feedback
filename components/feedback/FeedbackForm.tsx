"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ReportRating } from "@/lib/db/schema";
import {
  fetchSavedReport,
  ReportRequestError,
  submitRating,
} from "@/lib/reports/client";
import type { ReportView } from "@/lib/reports/handler";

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
  | { name: "saved"; report: ReportView }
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
 * It never moves focus into or out of the chat and does not touch its draft.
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

  // Show what the server already has for this conversation.
  useEffect(() => {
    let cancelled = false;
    setState({ name: "loading" });
    fetchSavedReport(conversationId)
      .then((report) => {
        if (cancelled) return;
        setState(report ? { name: "saved", report } : { name: "ready" });
        if (report) setOpen(true);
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
      if (live.current) setState({ name: "saved", report });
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
        onClick={() => setOpen((value) => !value)}
      >
        Feedback
      </button>

      {open && (
        <section id={panelId} className="feedback-panel" aria-labelledby={headingId}>
          <h2 id={headingId}>How is Esquire working for you?</h2>

          {state.name === "loading" && <p className="hint">Loading…</p>}

          {choosing && (
            <div className="ratings" role="group" aria-label="Rating">
              {RATINGS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  className="button"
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
                  <strong>Thanks, your rating is saved.</strong>
                </p>
                <p className="hint">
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
      )}
    </div>
  );
}
