"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { NextReportLink } from "@/components/inbox/InboxView";
import { announceOwnChange } from "@/lib/inbox/own-change";
import {
  jobStateDetail,
  suggestionStatusLabel,
  tagProvenance,
  type CardTagging,
} from "@/lib/tags/view";
import { TagPicker } from "./TagPicker";

/** How often the section asks again while AI work is still waiting. */
const REFRESH_MS = 2000;

type Change = { path: string; method: "POST" | "DELETE"; body?: unknown };

/**
 * Tag review on a triage card, directly under the attorney's words, as the
 * approved walkthrough has it. While suggestions wait, each is a ticked chip:
 * one "Confirm labels" approves the ticked ones and dismisses the rest. Tags
 * already on the report are chips with a remove control, and the picker adds
 * a saved tag or names a new one. Once nothing waits, the panel is the
 * compact "Labels confirmed" view, with a way back in and on to the next
 * report. The state of the job that asks AI sits inside the panel, with the
 * retry control when it has failed. The card's other sections are its
 * children and follow it.
 *
 * The hand controls never depend on the job: they work the same while it is
 * pending, retrying, failed or done. Nothing AI suggested is a tag until a
 * staff member confirms it.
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
  /** The editable view. A report whose tags are settled starts in the compact one. */
  const [open, setOpen] = useState(initial.tags.length === 0 || initial.proposals.length > 0);
  /** Suggestions the staff member has unticked: confirming dismisses them. */
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  /** The suggestion whose reason is showing. */
  const [inspected, setInspected] = useState<string | null>(null);
  const reasonId = useId();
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
          return true;
        }
        setError(answer?.error?.message ?? "That did not work. Please try again.");
      } catch {
        setError("The server could not be reached. Please try again.");
      } finally {
        setBusy(false);
      }
      return false;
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
  // Suggestions always need a person; so does a report with no tag at all.
  const reviewing = open || proposals.length > 0 || tags.length === 0;
  const chosen = proposals.filter((proposal) => !unchecked.has(proposal.tagId));
  const inspectedProposal = proposals.find((proposal) => proposal.tagId === inspected);

  // One action decides every suggestion: checked ones become tags, the rest
  // are dismissed. It stops at the first save that fails, so what is shown
  // stays what was saved, and pressing it again carries on.
  async function confirm() {
    for (const proposal of proposals) {
      const saved = await change({
        path: "proposals",
        method: "POST",
        body: {
          tagId: proposal.tagId,
          decision: unchecked.has(proposal.tagId) ? "dismiss" : "approve",
        },
      });
      if (!saved) return;
    }
    setUnchecked(new Set());
    setOpen(false);
  }

  const statusLabel =
    job === null || job.state !== "done" || proposals.length > 0 ? suggestionStatusLabel(job) : "";
  // The job that asks AI, beside the tags: words about suggestions, and the
  // only button among them is Retry. A finished job is not finished triage.
  const status = (
    <>
      <div
        className="status"
        data-testid="tagging-job"
        data-state={job?.state ?? "none"}
        hidden={job?.state === "done"}
      >
        <span data-testid="tagging-job-state" data-state={job?.state ?? "none"} aria-live="polite">
          {job?.state === "done" ? (
            <span className="visually-hidden">{statusLabel}</span>
          ) : (
            statusLabel
          )}
        </span>
        {job?.state !== "done" && <> · {jobStateDetail(job)}</>}
        {job?.error && job.state !== "done" && (
          <div data-testid="tagging-job-error">Last error: {job.error}</div>
        )}
      </div>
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
        <p className="notice-box" role="alert">
          {error}
        </p>
      )}
    </>
  );

  return (
    <>
      {reviewing ? (
        <section className="task" aria-label="Tags" data-testid="tagging" data-view="review">
          <h3>{proposals.length > 0 ? "Review suggested triage labels" : "Triage labels"}</h3>

          {(proposals.length > 0 || tags.length > 0) && (
            <div className="bar chips">
              {proposals.length > 0 && (
                <ul data-testid="tagging-proposals">
                  {proposals.map((proposal) => (
                    <li key={proposal.tagId} data-tag={proposal.tagId}>
                      <label
                        className="chip"
                        onMouseEnter={() => setInspected(proposal.tagId)}
                      >
                        <input
                          type="checkbox"
                          checked={!unchecked.has(proposal.tagId)}
                          disabled={busy}
                          aria-describedby={`${reasonId}-${proposal.tagId}`}
                          onFocus={() => setInspected(proposal.tagId)}
                          onChange={(event) => {
                            const next = new Set(unchecked);
                            if (event.target.checked) next.delete(proposal.tagId);
                            else next.add(proposal.tagId);
                            setUnchecked(next);
                            setInspected(proposal.tagId);
                          }}
                        />
                        {proposal.label}
                      </label>
                      <span id={`${reasonId}-${proposal.tagId}`} className="visually-hidden">
                        {" "}
                        Suggested because: {proposal.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {tags.length > 0 && (
                <ul data-testid="tagging-tags">
                  {tags.map((tag) => (
                    <li key={tag.id} className="chip" data-tag={tag.id} title={tagProvenance(tag)}>
                      {tag.label}
                      <span className="visually-hidden"> · {tagProvenance(tag)}</span>
                      <button
                        type="button"
                        className="chip-remove"
                        disabled={busy}
                        aria-label={`Remove tag ${tag.label}`}
                        onClick={() =>
                          change({ path: "tags", method: "DELETE", body: { tagId: tag.id } })
                        }
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {tags.length === 0 && proposals.length === 0 && (
            <div className="dim" data-testid="tagging-no-tags">
              No tags yet
            </div>
          )}

          {proposals.length > 0 && (
            <div className="dim" aria-hidden="true" data-testid="tagging-reason">
              {inspectedProposal
                ? `${inspectedProposal.label}: ${inspectedProposal.reason}`
                : "Suggested by AI. Point at or focus a label to see why."}
            </div>
          )}
          {status}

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

          {(proposals.length > 0 || tags.length > 0) && (
            <div className="bar">
              <button type="button" className="primary" disabled={busy} onClick={confirm}>
                {chosen.length === 0 && tags.length === 0 ? "Confirm without labels" : "Confirm labels"}
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="task" aria-label="Tags" data-testid="tagging" data-view="confirmed">
          <h3>
            <span aria-hidden="true">✓ </span>Labels confirmed
          </h3>
          <ul className="bar plain" data-testid="tagging-tags">
            {tags.map((tag) => (
              <li key={tag.id} data-tag={tag.id} title={tagProvenance(tag)}>
                {tag.label}
                <span className="visually-hidden"> ({tagProvenance(tag)})</span>
              </li>
            ))}
          </ul>
          {status}
          <div className="bar">
            <button type="button" disabled={busy} onClick={() => setOpen(true)}>
              Edit labels
            </button>
            <NextReportLink reference={reference} />
          </div>
        </section>
      )}

      {children}
    </>
  );
}
