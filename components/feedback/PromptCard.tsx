"use client";

import { useEffect, useRef, useState } from "react";
import type { PromptView } from "@/lib/conversations/store";
import type { ReportRating } from "@/lib/db/schema";
import { ReportRequestError, submitRating } from "@/lib/reports/client";
import type { ReportView } from "@/lib/reports/handler";

const RATINGS: { value: ReportRating; label: string }[] = [
  { value: "terrible", label: "Terrible" },
  { value: "not_good", label: "Not good" },
  { value: "fine", label: "Fine" },
  { value: "great", label: "Great" },
];

type State =
  | { name: "ready" }
  | { name: "saving" }
  | { name: "saved"; report: ReportView }
  | { name: "error"; message: string; rating: ReportRating };

/** One submission key per prompt, so a retry repeats the same submission. */
function submissionKeyFor(promptId: string): string {
  const name = `esquire:prompt-key:${promptId}`;
  const existing = window.sessionStorage.getItem(name);
  if (existing) return existing;
  const created = crypto.randomUUID();
  window.sessionStorage.setItem(name, created);
  return created;
}

/**
 * The feedback prompt: Esquire's one unrequested invitation to rate a task.
 * It appears under the reply that earned it, never takes focus and leaves
 * the chat draft alone. One click saves the rating as a report.
 */
export function PromptCard({
  prompt,
  conversationId,
}: {
  prompt: PromptView;
  conversationId: string;
}) {
  const [state, setState] = useState<State>(
    prompt.report ? { name: "saved", report: prompt.report } : { name: "ready" },
  );
  const [dismissed, setDismissed] = useState(false);
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  if (dismissed) return null;

  async function rate(rating: ReportRating) {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ name: "saving" });
    try {
      const report = await submitRating({
        submissionKey: submissionKeyFor(prompt.id),
        rating,
        conversationId,
        promptId: prompt.id,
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

  const question =
    prompt.about === "original_work"
      ? "Before this correction, how was the original result?"
      : "How did this turn out?";

  return (
    <aside className="prompt-card" aria-label="Feedback on this work" data-testid="feedback-prompt">
      <div className="prompt-card-head">
        <p>
          <strong>{question}</strong>
          <span className="hint"> {prompt.taskTitle}</span>
        </p>
        <button
          type="button"
          className="prompt-card-close"
          aria-label="Dismiss feedback prompt"
          onClick={() => setDismissed(true)}
        >
          ×
        </button>
      </div>

      {state.name !== "saved" && (
        <div className="ratings ratings-row" role="group" aria-label="Rating">
          {RATINGS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className="button"
              onClick={() => void rate(value)}
              disabled={state.name === "saving"}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div role="status" aria-live="polite">
        {state.name === "saving" && <p className="hint">Saving your rating…</p>}
        {state.name === "saved" && (
          <p>
            <strong>Thanks, your rating is saved.</strong>{" "}
            <span className="hint">
              You rated this{" "}
              <span data-testid="saved-rating">
                {RATINGS.find((r) => r.value === state.report.rating)?.label}
              </span>
              . Reference{" "}
              <span className="reference" data-testid="report-reference">
                {state.report.reference}
              </span>
            </span>
          </p>
        )}
      </div>

      {state.name === "error" && (
        <div className="notice notice-error" role="alert">
          <p>
            <strong>Not saved.</strong> {state.message}
          </p>
          <button type="button" className="button" onClick={() => void rate(state.rating)}>
            Try again
          </button>
        </div>
      )}
    </aside>
  );
}
