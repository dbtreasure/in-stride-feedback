import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/in-stride/Icon";
import { ROW_STATE_LABEL } from "@/lib/groups/view";
import { firmLabel } from "@/lib/triage/card-view";
import type { StaffReport } from "@/lib/staff/types";
import { Badge, type Actions } from "./GroupDetail";
import { count, received, type Review, type Candidate } from "./model";

function Proposal({
  candidate: { report, reason, duplicateOf, destination, held },
  manual,
  included,
  toggle,
  openReport,
  now,
}: {
  candidate: Candidate;
  manual: boolean;
  included: boolean;
  toggle: () => void;
  openReport: (report: StaffReport) => void;
  now: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = `evidence-${report.reference}`;
  return (
    <div className="proposal">
      <input type="checkbox" checked={included} aria-label={`Include ${report.title}`} onChange={toggle} />
      <button
        type="button"
        className="expand"
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span>
          <b>{report.title}</b>
          <small>
            {held && `${ROW_STATE_LABEL.held} · `}
            {firmLabel(report.firmName)}
            {report.linear && ` · ${report.linear.identifier}`}
            {destination &&
              ` → ${destination.title} · ${destination.linear?.identifier ?? "No Linear issue"}`}
          </small>
        </span>
        <Icon name="right" />
      </button>
      <div className="evidence" id={id} hidden={!expanded}>
        <small>
          {report.reference} · {received(report.createdAt, now)}
        </small>
        <p>{report.comment ? `“${report.comment}”` : "No comment submitted."}</p>
        <b>{manual ? "Selection" : "Why it matches"}</b>{" "}
        {manual ? "Selected manually for this group." : reason || "No reason provided."}
        {duplicateOf && (
          <p>
            <b>Likely duplicate of {duplicateOf.reference}</b>{" "}
            <span>{duplicateOf.reason}</span>
          </p>
        )}
        <div className="bar between">
          <span>{count(report.voters.length, "staff vote")}</span>
          <Badge item={report} />
          {!report.acknowledgedBy && <small>Opening marks this report read for the team.</small>}
          <button
            type="button"
            data-a="inspect"
            title="Opening marks this report read for the team"
            className="short"
            onClick={() => openReport(report)}
          >
            Open report <Icon name="right" />
          </button>
        </div>
      </div>
    </div>
  );
}

// One review can assign reports to several independent existing groups.
function hasIssueConflict(included: Candidate[]) {
  const issues = new Map<string | undefined, string>();
  for (const { report, destination } of included) {
    if (!report.linear) continue;
    const issue = destination?.linear?.identifier ?? issues.get(destination?.id);
    if (issue && issue !== report.linear.identifier) return true;
    issues.set(destination?.id, report.linear.identifier);
  }
  return false;
}

function heldReferences(review: Review) {
  return review.candidates.filter((candidate) => candidate.held).map(({ report }) => report.reference);
}

export function GroupDialog({
  reviews,
  actions,
  close,
  approved,
  openReport,
  error,
  now,
}: {
  reviews: Review[];
  actions: Actions;
  close: () => void;
  approved: (n: number) => void;
  openReport: (report: StaffReport) => void;
  error: string;
  now: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState(reviews[0]!);
  const [title, setTitle] = useState(review.title);
  const [excluded, setExcluded] = useState(() => heldReferences(review));
  const existing = review.kind === "existing";
  const manual = review.kind === "manual";
  const included = review.candidates.filter(({ report }) => !excluded.includes(report.reference));
  const conflict = hasIssueConflict(included);
  const invalid = actions.busy || conflict || (existing ? !included.length : included.length < 2 || !title.trim());

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function approve() {
    if (invalid) return;
    const done = () => approved(included.length);
    const held = review.candidates.flatMap(({ report, destination }) => {
      const groupId = destination?.id ?? review.id;
      return groupId && excluded.includes(report.reference) ? [{ reference: report.reference, groupId }] : [];
    });
    if (existing) {
      actions.save(
        {
          type: "assign",
          excluded: held,
          assignments: included.map(({ report, destination }) => ({
            reference: report.reference,
            groupId: destination!.id,
          })),
        },
        done
      );
    } else {
      actions.save(
        {
          type: "group",
          title: title.trim(),
          groupId: review.id,
          excluded: held,
          references: included.map(({ report }) => report.reference),
        },
        done
      );
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label="Review grouping"
      className="modal inbox-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!actions.busy) close();
      }}
    >
      <div className="bar between">
        <h2>{existing ? "Match existing groups" : manual ? "Group reports" : "Review suggested group"}</h2>
        <button className="plain short" disabled={actions.busy} onClick={close}>
          Close ×
        </button>
      </div>
      {reviews.length > 1 && (
        <select
          aria-label="Suggested group"
          value={review.id}
          onChange={(e) => {
            const next = reviews.find((r) => r.id === e.target.value)!;
            setReview(next);
            setTitle(next.title);
            setExcluded(heldReferences(next));
          }}
        >
          {reviews.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title} ({r.candidates.length})
            </option>
          ))}
        </select>
      )}
      {existing ? (
        <p className="sub">Each report keeps its reference and inherits the group’s Linear issue.</p>
      ) : (
        <input
          type="text"
          aria-label="Group name"
          placeholder="Group name"
          maxLength={100}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      {review.candidates.map((candidate) => {
        const ref = candidate.report.reference;
        const checked = !excluded.includes(ref);
        return (
          <Proposal
            key={ref}
            candidate={candidate}
            now={now}
            manual={manual}
            included={checked}
            toggle={() => setExcluded(checked ? [...excluded, ref] : excluded.filter((r) => r !== ref))}
            openReport={openReport}
          />
        );
      })}
      <div className="gap" />
      <small>Approval marks the selected reports read for everyone.</small>
      {conflict && (
        <p role="alert">Reports linked to different Linear issues cannot share a group. Select only one issue per group.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="gap" />
      <div className="bar between">
        <button disabled={actions.busy} onClick={close}>
          Cancel
        </button>
        <button className="solid" disabled={invalid} onClick={approve}>
          {existing ? "Confirm matches" : "Approve group"} ({included.length})
        </button>
      </div>
    </dialog>
  );
}
