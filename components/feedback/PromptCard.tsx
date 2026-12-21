"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import type { PromptView } from "@/lib/conversations/store";
import type { ReportRating } from "@/lib/db/schema";
import { ReportRequestError, submitRating } from "@/lib/reports/client";
import type { ReportView } from "@/lib/reports/handler";
import { CommentBox, keepFocus } from "./CommentBox";

const RATINGS: { value: ReportRating; label: string }[] = [
  { value: "terrible", label: "Terrible" },
  { value: "not_good", label: "Not good" },
  { value: "fine", label: "Fine" },
  { value: "great", label: "Great" },
];

type State =
  | { name: "ready" }
  | { name: "saving" }
  /** `commented`: the report's one comment has been sent from this card. */
  | { name: "saved"; report: ReportView; commented: boolean }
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
 * the chat draft alone. One click saves the rating as a report, and the
 * optional comment box opens in the same card. Dismissing the card discards
 * any unsent comment and keeps the rating.
 */
export function PromptCard({
  prompt,
  conversationId,
  cardRef,
  onRate,
  onSettled,
}: {
  prompt: PromptView;
  conversationId: string;
  /** The card's element, for a caller that scrolls it into view. */
  cardRef?: Ref<HTMLElement>;
  onRate?: () => void;
  /** Called once the prompt is answered with a rating, or dismissed. */
  onSettled?: () => void;
}) {
  const [state, setState] = useState<State>(
    // A prompt that arrives already answered offers no comment box.
    prompt.report
      ? { name: "saved", report: prompt.report, commented: true }
      : { name: "ready" },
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
    onRate?.();
    inFlight.current = true;
    setState({ name: "saving" });
    try {
      const report = await submitRating({
        submissionKey: submissionKeyFor(prompt.id),
        rating,
        conversationId,
        promptId: prompt.id,
      });
      if (live.current) setState({ name: "saved", report, commented: false });
      onSettled?.();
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

  // The walkthrough's two questions, with "result" standing for the task:
  // its title comes from data and is shown beside the question.
  const question =
    prompt.about === "original_work"
      ? "How did the original result go?"
      : "How useful was this result?";

  return (
    <aside
      ref={cardRef}
      className="prompt-card"
      aria-label="Feedback on this work"
      data-testid="feedback-prompt"
    >
      <div className="prompt-card-head">
        <div className="prompt-card-title">
          {state.name !== "saved" && (
            <p>
              <strong>{question}</strong>{" "}
              <small className="prompt-card-task">{prompt.taskTitle}</small>
            </p>
          )}
          <div role="status" aria-live="polite">
            {state.name === "saved" && (
              <>
                <p>
                  <strong>
                    {state.commented && !prompt.report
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
        </div>
        <button
          type="button"
          className="prompt-card-close"
          aria-label="Dismiss feedback prompt"
          onMouseDown={keepFocus}
          onClick={() => {
            setDismissed(true);
            onSettled?.();
          }}
        >
          ×
        </button>
      </div>

      {state.name !== "saved" && (
        <div className="ratings" role="group" aria-label="Rating">
          {RATINGS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className="button"
              onMouseDown={keepFocus}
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
      </div>

      {state.name === "saved" && !state.commented && (
        <CommentBox
          reference={state.report.reference}
          conversationId={conversationId}
          rating={state.report.rating}
          suggestion={prompt.suggestions?.[state.report.rating]}
          onSent={() => setState({ ...state, commented: true })}
        />
      )}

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
