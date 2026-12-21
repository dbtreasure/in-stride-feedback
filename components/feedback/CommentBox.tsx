"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ReportRating } from "@/lib/db/schema";
import { ReportRequestError, submitComment } from "@/lib/reports/client";
import { COMMENT_MAX_CHARS, COMMENT_QUESTIONS } from "@/lib/reports/comment-rules";
import type { CommentBasis } from "@/lib/reports/store";

type Phase =
  | { name: "ready" }
  | { name: "sending" }
  /** `final`: the report already has a different comment; retrying cannot help. */
  | { name: "error"; message: string; final: boolean };

/**
 * Keeps keyboard focus where it is when a button is clicked with the mouse,
 * so giving feedback never pulls the attorney out of the chat composer.
 * Keyboard users still reach and press the button as usual.
 */
export function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

/**
 * The optional comment that may follow a rating. It asks a question specific
 * to the rating and, for a feedback prompt, offers Esquire's suggested comment
 * in gray. It never takes focus by itself.
 *
 * Tab in the field accepts the suggestion for editing; typing or pasting
 * replaces it; "Send comment" sends the visible suggestion or the attorney's
 * text. A report takes one comment, so the box is gone once it is sent.
 */
export function CommentBox({
  reference,
  conversationId,
  rating,
  suggestion,
  onSent,
}: {
  reference: string;
  conversationId: string;
  rating: ReportRating;
  /** Esquire's suggested comment for this rating. The feedback form has none. */
  suggestion?: string;
  onSent: () => void;
}) {
  const offered = suggestion?.trim() ?? "";
  const [text, setText] = useState("");
  /** True while the untouched suggestion is what "Send comment" would send. */
  const [offering, setOffering] = useState(offered !== "");
  const [basis, setBasis] = useState<CommentBasis>("own");
  const [phase, setPhase] = useState<Phase>({ name: "ready" });
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const box = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  /**
   * Brings the question, the field and "Send comment" into view together
   * when part of them is out of it; where there is not room for all three,
   * the field and its Send win. It moves no focus, and does nothing when they
   * already show.
   */
  function showWhole() {
    box.current?.scrollIntoView({ block: "nearest" });
    actions.current?.scrollIntoView({ block: "nearest" });
  }
  // The newly expanded form can extend below the transcript on phones.
  // Expose the field and its action without moving focus or opening a keyboard.
  useEffect(() => {
    showWhole();
  }, []);
  // While the attorney is in the field, a window that shrinks (a phone's
  // keyboard opening) must not leave "Send comment" under the chat composer.
  useEffect(() => {
    const follow = () => {
      if (!box.current?.contains(document.activeElement)) return;
      box.current.scrollIntoView({ block: "nearest" });
      actions.current?.scrollIntoView({ block: "nearest" });
    };
    const viewport = window.visualViewport;
    window.addEventListener("resize", follow);
    viewport?.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("resize", follow);
      viewport?.removeEventListener("resize", follow);
    };
  }, []);
  const fieldId = useId();
  const hintId = useId();

  function onChange(value: string) {
    setText(value);
    // The first keystroke or paste replaces the suggestion; an accepted
    // suggestion that is emptied out is no longer the starting point.
    if (offering || value === "") setBasis("own");
    setOffering(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const plainTab =
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey;
    if (!plainTab || !offering) return;
    // Accept the suggestion for editing instead of leaving the field.
    event.preventDefault();
    setText(offered);
    setBasis("suggestion");
    setOffering(false);
  }

  const sending = phase.name === "sending";
  const refused = phase.name === "error" && phase.final;
  const canSend = !sending && !refused && (offering || text.trim() !== "");

  async function send() {
    if (inFlight.current || !canSend) return;
    inFlight.current = true;
    setPhase({ name: "sending" });
    try {
      await submitComment({
        reference,
        conversationId,
        comment: offering ? offered : text,
        basis: offering ? "suggestion" : basis,
      });
      if (live.current) onSent();
    } catch (error) {
      if (!live.current) return;
      const known = error instanceof ReportRequestError;
      setPhase({
        name: "error",
        final: known && error.code === "already_commented",
        message: known
          ? error.message
          : "Your comment could not be saved right now. Please try again.",
      });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <div className="comment-box" ref={box} onFocus={showWhole}>
      <label htmlFor={fieldId}>{COMMENT_QUESTIONS[rating]}</label>
      {offered && (
        <small id={hintId} className="hint">
          Send our suggestion or type your own.
        </small>
      )}
      <textarea
        id={fieldId}
        value={text}
        onChange={(event) => {
          onChange(event.target.value);
          showWhole();
        }}
        onKeyDown={onKeyDown}
        placeholder={offering ? offered : ""}
        aria-describedby={offered ? hintId : undefined}
        rows={2}
        maxLength={COMMENT_MAX_CHARS}
        readOnly={sending}
      />
      {phase.name === "error" && (
        <p className="comment-error" role="alert">
          <strong>Not sent.</strong> {phase.message}
        </p>
      )}
      <div className="comment-actions" ref={actions}>
        <button
          type="button"
          className="button button-primary"
          onMouseDown={keepFocus}
          onClick={() => void send()}
          disabled={!canSend}
        >
          {sending ? "Sending…" : "Send comment"}
        </button>
      </div>
    </div>
  );
}
