"use client";

import { useState } from "react";
import { authorRoleLabel, createdLabel, type InternalView } from "@/lib/triage/card-view";
import { MAX_INTERNAL_COMMENT_CHARS } from "@/lib/triage/internal-rules";

/** Drafts survive a background refresh and clear only after a successful save. */
export function InternalSection({
  comments,
  busy,
  onAdd,
}: {
  comments: InternalView["comments"];
  busy: boolean;
  onAdd: (body: string, onSaved: () => void) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <section className="zone" aria-label="Private discussion">
      <h3>Private discussion</h3>
      {comments.length > 0 && (
        <ol className="report-thread" data-testid="internal-thread">
          {comments.map((entry) => (
            <li key={entry.id} data-role={entry.authorRole}>
              <div className="bar">
                <b>{entry.authorName}</b>
                <small>
                  {authorRoleLabel(entry.authorRole)} ·{" "}
                  <time dateTime={entry.createdAt}>{createdLabel(entry.createdAt)}</time>
                </small>
              </div>
              <p>{entry.body}</p>
            </li>
          ))}
        </ol>
      )}
      <form
        className="bar"
        onSubmit={(event) => {
          event.preventDefault();
          if (note.trim() && !busy) onAdd(note.trim(), () => setNote(""));
        }}
      >
        <input
          className="report-note"
          aria-label="Private note"
          placeholder="Leave a private note"
          maxLength={MAX_INTERNAL_COMMENT_CHARS}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" disabled={!note.trim() || busy}>Add note</button>
      </form>
    </section>
  );
}
