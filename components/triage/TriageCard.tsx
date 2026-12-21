"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { Icon } from "@/components/in-stride/Icon";
import { Badge, Vote } from "@/components/inbox/GroupDetail";
import { received } from "@/components/inbox/model";
import { groupUrl, reportUrl } from "@/components/inbox/navigation";
import { BOARD_COLUMNS, columnOf, isOwnerLane, COLUMN_LABEL } from "@/lib/kanban/view";
import { staffAction } from "@/lib/staff/client";
import type { StaffAction, StaffGroup, StaffReport } from "@/lib/staff/types";
import { createdLabel, customerLabel, firmLabel, type InternalView } from "@/lib/triage/card-view";
import { InternalSection } from "./InternalSection";
import { reportOrigin } from "./navigation";

export function TriageCard({
  report,
  group,
  proposal,
  now,
  back,
  internal,
  watcher,
  receipt,
  retries,
  children,
}: {
  report: StaffReport;
  group?: StaffGroup;
  proposal?: { id: string; title: string };
  now: number;
  back: string | null;
  internal: InternalView;
  watcher: ReactNode;
  receipt: ReactNode;
  retries: { id: string; label: string }[];
  children: ReactNode;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [showVoters, setShowVoters] = useState(false);
  const { reference, acknowledgedBy, archived, key, aiFlagged, escalated } = report;
  const origin = reportOrigin(back, archived);
  const work = group ?? report;
  const linear = work.linear ?? report.linear;
  const stage = columnOf({ urgent: work.escalated, aiFlagged: work.aiFlagged, lane: work.lane });
  const voters = internal.upvotes.voters;

  const save = useCallback(
    (action: StaffAction, onSaved?: () => void) => {
      setError(null);
      startTransition(async () => {
        try {
          await staffAction(action);
          onSaved?.();
          if (action.type === "archive") {
            const next = new URL(origin.list, window.location.origin);
            if (next.pathname === "/inbox")
              next.searchParams.set("moved", action.archived ? "archive" : "restore");
            router.replace(next.pathname + next.search);
          }
          router.refresh();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "Could not save this change. Try again.");
        }
      });
    },
    [router, origin.list]
  );

  function retry(jobId: string) {
    setError(null);
    startTransition(async () => {
      try {
        const response = await fetch(`/api/inbox/reports/${reference}/jobs/${jobId}/retry`, {
          method: "POST",
        });
        if (!response.ok) {
          const body = await response.json();
          setError(body.error?.message ?? "Could not retry this job. Try again.");
        }
        router.refresh();
      } catch {
        setError("The server could not be reached. Please try again.");
      }
    });
  }

  // This component is keyed by reference. A server refresh, including one after
  // “Mark unread”, must never count as another open. Prefetches run no effects.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (!acknowledgedBy) save({ type: "read", reference, read: true });
  }, [acknowledgedBy, reference, save]);

  return (
    <article className="report-detail" aria-labelledby="report-title" data-testid="triage-card">
      <div className="bar between intro">
        <Link className="plain" data-a="back" href={origin.href}>
          <Icon name="back" /> Back to {origin.label}
        </Link>
        <div className="bar">
          <button disabled={busy} onClick={() => save({ type: "read", reference, read: !acknowledgedBy })}>
            {acknowledgedBy ? "Mark unread" : "Mark read"}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              save({
                type: "archive",
                references: archived && group ? group.references : [reference],
                archived: !archived,
              })
            }
          >
            {archived ? (group ? "Unarchive group" : "Unarchive") : "Archive"}
          </button>
        </div>
      </div>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <div className="cap">
        <span data-testid="triage-card-reference">{reference}</span> ·{" "}
        <span data-testid="triage-card-customer">{customerLabel(report.customerName)}</span> ·{" "}
        <span data-testid="triage-card-firm">{firmLabel(report.firmName)}</span>
      </div>
      <h1 id="report-title" data-testid="triage-card-title">
        {report.title}
      </h1>
      <div className="sub bar">
        <span data-testid="triage-card-status" aria-live="polite">
          {acknowledgedBy ? `Acknowledged by ${acknowledgedBy}` : "Unread"}
        </span>
        ·{" "}
        <time dateTime={report.createdAt} title={createdLabel(report.createdAt)}>
          {received(report.createdAt, now)}
        </time>
        {watcher}
      </div>

      <div className="pair" data-testid="internal">
        <div>
          {children}
          <InternalSection
            comments={internal.comments}
            busy={busy || archived}
            onAdd={(body, clear) => save({ type: "note", key, body }, clear)}
          />
        </div>
        <div className="side">
          <section className="zone">
            <h3>Staff support</h3>
            <div className="bar">
              <Vote item={report} actions={{ busy, save }} />
              <button className="plain" aria-expanded={showVoters} onClick={() => setShowVoters(!showVoters)}>
                {voters.length === 1 ? "supporter" : "supporters"}
              </button>
            </div>
            {showVoters && (
              <small data-testid="internal-upvote-voters">
                {voters.map((voter) => voter.name).join(", ") || "No staff votes yet"}
              </small>
            )}
          </section>
          <section className="zone">
            <h3>Urgency</h3>
            {(escalated || aiFlagged) && (
              <div>
                <Badge item={report} />
              </div>
            )}
            {escalated && internal.escalation && (
              <details data-testid="internal-escalation">
                <summary>Requested by {internal.escalation.requestedBy}</summary>
                <p data-testid="internal-escalation-reason">{internal.escalation.reason}</p>
                <small>{createdLabel(internal.escalation.createdAt)}</small>
              </details>
            )}
            {!escalated && (
              <button
                className={aiFlagged ? "solid" : undefined}
                disabled={busy || archived}
                onClick={() => save({ type: "urgency", key, urgent: true })}
              >
                {aiFlagged ? "Confirm urgency" : "Request urgent review"}
              </button>
            )}
            {(escalated || aiFlagged) && (
              <button
                disabled={busy || archived}
                onClick={() => save({ type: "urgency", key, urgent: false })}
              >
                {escalated ? "Clear urgency" : "Dismiss flag"}
              </button>
            )}
          </section>
          <section className="zone">
            <h3>Product decision</h3>
            <select
              aria-label="Stage"
              value={stage}
              disabled={busy || archived || !!linear}
              onChange={(event) => {
                const lane = event.target.value;
                if (lane === "urgent" || isOwnerLane(lane)) save({ type: "stage", key: work.key, lane });
              }}
            >
              {BOARD_COLUMNS.map((lane) => (
                <option key={lane} value={lane} disabled={lane !== "urgent" && !isOwnerLane(lane)}>
                  {COLUMN_LABEL[lane]}
                </option>
              ))}
            </select>
            <small>
              {linear ? (
                <>
                  Linear ·{" "}
                  <a href={linear.url} target="_blank" rel="noopener noreferrer">
                    {linear.identifier}
                  </a>
                  {linear.stateName && <> · {linear.stateName}</>}
                </>
              ) : (
                "No Linear issue"
              )}
            </small>
            {group && (
              <Link
                className="plain"
                data-testid="report-grouping"
                href={
                  origin.groupId === group.id
                    ? origin.href
                    : groupUrl(group.id, reportUrl(reference, origin.href), archived)
                }
              >
                <Icon name="group" /> {group.title}
              </Link>
            )}
            {proposal && (
              <Link
                className="plain"
                data-testid="report-grouping"
                href={`/inbox?review=${encodeURIComponent(proposal.id)}`}
              >
                <Icon name="group" /> Review suggested group · {proposal.title}
              </Link>
            )}
          </section>
          {receipt}
          {retries.length > 0 && (
            <section className="zone" aria-label="Failed jobs">
              <h3>Failed jobs</h3>
              {retries.map(({ id, label }) => (
                <button type="button" key={id} disabled={busy} onClick={() => retry(id)}>
                  {label}
                </button>
              ))}
            </section>
          )}
        </div>
      </div>
    </article>
  );
}
