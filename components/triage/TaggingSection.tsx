"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  jobStateDetail,
  jobStateLabel,
  tagProvenance,
  type CardTagging,
} from "@/lib/tags/view";
import "./tagging.css";

/** How often the section asks again while AI work is still waiting. */
const REFRESH_MS = 2000;

type Change = { path: string; method: "POST" | "DELETE"; body?: unknown };

/**
 * The tagging section of a triage card: the report's tags, what AI proposed,
 * a way to add and remove tags by hand, and the state of the background job.
 *
 * The hand controls never depend on the job: they work the same while it is
 * pending, retrying, failed or done. Nothing AI proposed is shown as a tag
 * until a staff member approves it.
 */
export function TaggingSection({
  reference,
  initial,
}: {
  reference: string;
  initial: CardTagging;
}) {
  const [tagging, setTagging] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  const selectId = useId();
  const base = `/api/inbox/reports/${reference}`;
  // A refresh that began before a change must not overwrite that change.
  const version = useRef(0);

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
    <section className="triage-card-section tagging" aria-label="Tags" data-testid="tagging">
      <h3>Tags</h3>
      {tags.length === 0 ? (
        <p className="triage-card-empty" data-testid="tagging-no-tags">
          No tags yet
        </p>
      ) : (
        <ul className="tagging-list" data-testid="tagging-tags">
          {tags.map((tag) => (
            <li key={tag.id} className="tagging-tag" data-tag={tag.id}>
              <span className="tagging-chip">{tag.label}</span>
              <span className="hint">{tagProvenance(tag)}</span>
              <button
                type="button"
                className="button button-quiet tagging-action"
                disabled={busy}
                aria-label={`Remove tag ${tag.label}`}
                onClick={() => change({ path: "tags", method: "DELETE", body: { tagId: tag.id } })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {proposals.length > 0 && (
        <div className="tagging-proposals" data-testid="tagging-proposals">
          <h4>Proposed by AI</h4>
          <p className="hint">Not tags until you approve them.</p>
          <ul className="tagging-list">
            {proposals.map((proposal) => (
              <li key={proposal.tagId} className="tagging-proposal" data-tag={proposal.tagId}>
                <div>
                  <span className="tagging-chip tagging-chip-proposed">{proposal.label}</span>
                  <p className="tagging-reason">{proposal.reason}</p>
                </div>
                <div className="tagging-actions">
                  <button
                    type="button"
                    className="button button-primary tagging-action"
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
                    className="button button-quiet tagging-action"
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
                </div>
              </li>
            ))}
          </ul>
        </div>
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
          <label htmlFor={selectId}>Add a tag</label>
          <select id={selectId} value={chosen} onChange={(event) => setChoice(event.target.value)}>
            <option value="">Choose a tag…</option>
            {available.map((tag) => (
              <option key={tag.id} value={tag.id} title={tag.description}>
                {tag.label}
              </option>
            ))}
          </select>
          <button type="submit" className="button" disabled={busy || !chosen}>
            Add tag
          </button>
        </form>
      )}

      {error && (
        <p className="tagging-error" role="alert">
          {error}
        </p>
      )}

      <div className="tagging-job" data-testid="tagging-job" data-state={job?.state ?? "none"}>
        <p>
          <span className="hint">AI tag proposals</span>{" "}
          {job && (
            <strong className="tagging-job-state" data-testid="tagging-job-state">
              {jobStateLabel(job.state)}
            </strong>
          )}
        </p>
        <p className="hint" aria-live="polite">
          {jobStateDetail(job)}
        </p>
        {job?.error && (
          <p className="hint" data-testid="tagging-job-error">
            Last error: {job.error}
          </p>
        )}
        {job?.state === "failed" && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => change({ path: `jobs/${job.id}/retry`, method: "POST" })}
          >
            Retry
          </button>
        )}
      </div>
    </section>
  );
}
