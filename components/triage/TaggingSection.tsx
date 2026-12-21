"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { announceOwnChange } from "@/lib/inbox/own-change";
import {
  jobStateDetail,
  reviewProgress,
  suggestionStatusLabel,
  tagProvenance,
  type CardTagging,
} from "@/lib/tags/view";
import { TagPicker } from "./TagPicker";

/** How often the section asks again while AI work is still waiting. */
const REFRESH_MS = 2000;

type Change = { path: string; method: "POST" | "DELETE"; body?: unknown };

/**
 * Tag review on a triage card, directly under the attorney's words: what AI
 * suggested, each with a way to approve or dismiss it, the tags a staff
 * member has confirmed, and a picker to add a saved tag or name a new one.
 * Review progress and the state of the job that asks AI sit beside the tags,
 * with the retry control when it has failed. The card's other sections are
 * its children and follow it.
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
  const base = `/api/inbox/reports/${reference}`;
  // A refresh that began before a change must not overwrite that change.
  const version = useRef(0);

  // The server read the report again (it changed while open): show that. What
  // is being typed into the picker and any error stay as they are.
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
  const heading =
    proposals.length > 0 ? "Review suggested tags" : tags.length > 0 ? "Tags confirmed" : "Tags";

  return (
    <>
      <section className="task" aria-label="Tags" data-testid="tagging">
        <h3>
          {proposals.length === 0 && tags.length > 0 && <span aria-hidden="true">✓ </span>}
          {heading}
        </h3>

        {/* Progress sits beside the tags. A finished job is not finished triage. */}
        <div className="status" data-testid="tagging-job" data-state={job?.state ?? "none"}>
          <span data-testid="tagging-progress">
            {reviewProgress({ proposals: proposals.length, tags: tags.length })}
          </span>
          {(job === null || job.state !== "done" || proposals.length > 0) && " · "}
          <span data-testid="tagging-job-state" data-state={job?.state ?? "none"} aria-live="polite">
            {(job === null || job.state !== "done" || proposals.length > 0) && suggestionStatusLabel(job)}
          </span>
        </div>

        {proposals.length > 0 && (
          <div className="group" data-testid="tagging-proposals">
            <div className="cap">Awaiting review · {proposals.length}</div>
            <ul>
              {proposals.map((proposal) => (
                <li key={proposal.tagId} className="row" data-tag={proposal.tagId}>
                  <span className="chip chip-proposed">{proposal.label}</span>
                  <span className="dim why">{proposal.reason}</span>
                  <span className="bar">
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
          <div className="group">
            <div className="cap">Confirmed · {tags.length}</div>
            <ul className="bar" data-testid="tagging-tags">
              {tags.map((tag) => (
                <li key={tag.id} className="chip" data-tag={tag.id} title={tagProvenance(tag)}>
                  {tag.label}
                  <span className="visually-hidden"> · {tagProvenance(tag)}</span>
                  <button
                    type="button"
                    className="chip-remove"
                    disabled={busy}
                    aria-label={`Remove tag ${tag.label}`}
                    onClick={() => change({ path: "tags", method: "DELETE", body: { tagId: tag.id } })}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {tags.length === 0 && proposals.length === 0 && (
          <div className="dim" data-testid="tagging-no-tags">
            No tags yet
          </div>
        )}

        <TagPicker
          available={available}
          suggested={proposals}
          applied={tags}
          disabled={busy}
          onChoose={(choice) =>
            change({
              path: "tags",
              method: "POST",
              body: choice.kind === "existing" ? { tagId: choice.tagId } : { label: choice.label },
            })
          }
        />

        {job?.state !== "done" && <div className="dim">{jobStateDetail(job)}</div>}
        {job?.error && (
          <div className="dim" data-testid="tagging-job-error">
            Last error: {job.error}
          </div>
        )}
        {job?.state === "failed" && (
          <div className="bar">
            <button
              type="button"
              disabled={busy}
              onClick={() => change({ path: `jobs/${job.id}/retry`, method: "POST" })}
            >
              Retry
            </button>
          </div>
        )}

        {error && (
          <p className="tagging-error" role="alert">
            {error}
          </p>
        )}
      </section>

      {children}
    </>
  );
}
