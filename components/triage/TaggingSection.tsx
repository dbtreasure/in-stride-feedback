"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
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

/** Manual tags and AI suggestions remain independent of acknowledgment. */
export function TaggingSection({
  reference,
  initial,
}: {
  reference: string;
  /** The section as the server last read it. A newer read replaces what is shown. */
  initial: CardTagging;
}) {
  const [tagging, setTagging] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    <section className="report-tags" aria-label="Tags" data-testid="tagging">
      <h3>Tags</h3>
      <div className="bar">
        {tags.length > 0 && (
          <ul className="bar" data-testid="tagging-tags">
            {tags.map((tag) => (
              <li key={tag.id} data-tag={tag.id}>
                <button
                  type="button"
                  className="short"
                  data-a="untag"
                  title={tagProvenance(tag)}
                  disabled={busy}
                  aria-label={`Remove tag ${tag.label}`}
                  onClick={() => change({ path: "tags", method: "DELETE", body: { tagId: tag.id } })}
                >
                  {tag.label} <span aria-hidden="true">×</span>
                  <span className="visually-hidden"> · {tagProvenance(tag)}</span>
                </button>
              </li>
            ))}
          </ul>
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
      </div>
      {proposals.length > 0 && (
        <div className="bar short">
          <ul className="bar" data-testid="tagging-proposals">
            {proposals.map((proposal) => (
              <li key={proposal.tagId} data-tag={proposal.tagId}>
                <label
                  onMouseEnter={() => setInspected(proposal.tagId)}
                  onMouseLeave={() => setInspected(null)}
                >
                  <input
                    type="checkbox"
                    checked={!unchecked.has(proposal.tagId)}
                    disabled={busy}
                    aria-describedby={`${reasonId}-${proposal.tagId}`}
                    onFocus={() => setInspected(proposal.tagId)}
                    onBlur={() => setInspected(null)}
                    onChange={(event) => {
                      const next = new Set(unchecked);
                      if (event.target.checked) next.delete(proposal.tagId);
                      else next.add(proposal.tagId);
                      setUnchecked(next);
                      setInspected(proposal.tagId);
                    }}
                  />{" "}
                  {proposal.label}
                </label>
                <span id={`${reasonId}-${proposal.tagId}`} className="visually-hidden">
                  Suggested because {proposal.reason}
                </span>
              </li>
            ))}
          </ul>
          <small>AI {proposals.length === 1 ? "suggestion" : "suggestions"}</small>
          <button type="button" disabled={busy} onClick={confirm}>Confirm tags</button>
        </div>
      )}
      {inspectedProposal && (
        <small aria-hidden="true" data-testid="tagging-reason">
          {inspectedProposal.label} · {inspectedProposal.reason}
        </small>
      )}
      {status}
    </section>
  );
}
