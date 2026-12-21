"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { announceOwnChange } from "@/lib/inbox/own-change";
import {
  jobStateDetail,
  jobStateLabel,
  tagProvenance,
  type CardTagging,
} from "@/lib/tags/view";

/** How often the section asks again while AI work is still waiting. */
const REFRESH_MS = 2000;

type Change = { path: string; method: "POST" | "DELETE"; body?: unknown };

/**
 * Tag review on a triage card: the report's tags, what AI suggested with a
 * way to approve or dismiss each, and a way to add a tag by hand. It sits
 * directly under the attorney's words; its children (the card's context and
 * private activity) follow, and the state of the background job that asks AI
 * comes last, with the rest of the staff-only activity.
 *
 * The hand controls never depend on the job: they work the same while it is
 * pending, retrying, failed or done. Nothing AI suggested is shown as a tag
 * until a staff member approves it.
 */
export function TaggingSection({
  reference,
  initial,
  children,
}: {
  reference: string;
  /** The section as the server last read it. A newer read replaces what is shown. */
  initial: CardTagging;
  children?: ReactNode;
}) {
  const [tagging, setTagging] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  const selectId = useId();
  const base = `/api/inbox/reports/${reference}`;
  // A refresh that began before a change must not overwrite that change.
  const version = useRef(0);

  // The server read the report again (it changed while open): show that. The
  // tag being chosen and any error stay as they are.
  if (initial !== seen) {
    setSeen(initial);
    setTagging(initial);
  }

  const change = useCallback(
    async ({ path, method, body }: Change) => {
      setBusy(true);
      setError(null);
      version.current += 1;
      try {
        const response = await fetch(`${base}/${path}`, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body ?? {}),
        });
        const answer = (await response.json().catch(() => null)) as {
          tagging?: CardTagging;
          error?: { message?: string };
        } | null;
        if (response.ok && answer?.tagging) {
          version.current += 1;
          setTagging(answer.tagging);
          announceOwnChange();
        } else {
          setError(answer?.error?.message ?? "That did not work. Please try again.");
        }
      } catch {
        setError("The server could not be reached. Please try again.");
      } finally {
        setBusy(false);
      }
    },
    [base],
  );

  // While AI work is waiting, look again now and then. Each look is also a
  // use of the Inbox, which is what starts a job that has become due.
  const waiting = tagging.job?.state === "pending" || tagging.job?.state === "retrying";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      const asked = version.current;
      try {
        const response = await fetch(`${base}/tagging`, { cache: "no-store" });
        if (!response.ok) return;
        const answer = (await response.json()) as { tagging: CardTagging };
        if (version.current === asked) setTagging(answer.tagging);
      } catch {
        // A missed refresh is not worth a message; the next one follows.
      }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [base, waiting]);

  const { tags, proposals, available, job } = tagging;
  const chosen = available.some((tag) => tag.id === choice) ? choice : "";

  return (
    <>
      <section className="triage-task tagging" aria-label="Tags" data-testid="tagging">
        <h3>{proposals.length > 0 ? "Review suggested tags" : "Tags"}</h3>

        {proposals.length > 0 && (
          <div className="tagging-proposals" data-testid="tagging-proposals">
            <h4 className="cap">Suggested tags</h4>
            <ul>
              {proposals.map((proposal) => (
                <li key={proposal.tagId} data-tag={proposal.tagId}>
                  <p>
                    <span className="tagging-chip tagging-chip-proposed">{proposal.label}</span>{" "}
                    <span className="dim">{proposal.reason}</span>
                  </p>
                  <span className="tagging-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      aria-label={`Approve ${proposal.label}`}
                      onClick={() =>
                        change({
                          path: "proposals",
                          method: "POST",
                          body: { tagId: proposal.tagId, decision: "approve" },
                        })
                      }
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Dismiss ${proposal.label}`}
                      onClick={() =>
                        change({
                          path: "proposals",
                          method: "POST",
                          body: { tagId: proposal.tagId, decision: "dismiss" },
                        })
                      }
                    >
                      Dismiss
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tags.length > 0 && (
          <ul className="tagging-tags" data-testid="tagging-tags">
            {tags.map((tag) => (
              <li key={tag.id} data-tag={tag.id}>
                <span className="tagging-chip">
                  {tag.label}
                  <button
                    type="button"
                    className="tagging-remove"
                    disabled={busy}
                    aria-label={`Remove tag ${tag.label}`}
                    onClick={() => change({ path: "tags", method: "DELETE", body: { tagId: tag.id } })}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </span>{" "}
                <span className="dim">{tagProvenance(tag)}</span>
              </li>
            ))}
          </ul>
        )}
        {tags.length === 0 && proposals.length === 0 && (
          <p className="dim" data-testid="tagging-no-tags">
            No tags yet
          </p>
        )}

        {available.length > 0 && (
          <form
            className="tagging-add"
            onSubmit={(event) => {
              event.preventDefault();
              if (!chosen) return;
              setChoice("");
              void change({ path: "tags", method: "POST", body: { tagId: chosen } });
            }}
          >
            <label htmlFor={selectId} className="visually-hidden">
              Add a tag
            </label>
            <select id={selectId} value={chosen} onChange={(event) => setChoice(event.target.value)}>
              <option value="">Add a tag by hand…</option>
              {available.map((tag) => (
                <option key={tag.id} value={tag.id} title={tag.description}>
                  {tag.label}
                </option>
              ))}
            </select>
            <button type="submit" disabled={busy || !chosen}>
              Add tag
            </button>
          </form>
        )}

        {job?.state !== "done" && (
          <p className="dim" aria-live="polite">
            {jobStateDetail(job)}
          </p>
        )}

        {error && (
          <p className="tagging-error" role="alert">
            {error}
          </p>
        )}
      </section>

      {children}

      <section
        className="triage-background"
        aria-label="Background work"
        data-testid="tagging-job"
        data-state={job?.state ?? "none"}
      >
        <p>
          <span className="dim">AI tag suggestions ·</span>{" "}
          {job ? (
            <b data-testid="tagging-job-state">{jobStateLabel(job.state)}</b>
          ) : (
            <span className="dim">Not asked</span>
          )}
          {job?.state === "failed" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => change({ path: `jobs/${job.id}/retry`, method: "POST" })}
            >
              Retry
            </button>
          )}
        </p>
        {job?.error && (
          <p className="dim" data-testid="tagging-job-error">
            Last error: {job.error}
          </p>
        )}
      </section>
    </>
  );
}
