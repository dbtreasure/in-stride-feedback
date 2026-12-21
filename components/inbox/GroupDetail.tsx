import { useState } from "react";
import { Icon } from "@/components/in-stride/Icon";
import { BOARD_COLUMNS, COLUMN_LABEL, isOwnerLane } from "@/lib/kanban/view";
import type { StaffAction, StaffFacts, StaffGroup, StaffReport } from "@/lib/staff/types";
import { firmLabel } from "@/lib/triage/card-view";
import { groupSummary, urgency, type Item } from "./model";

export type Actions = {
  busy: boolean;
  save: (action: StaffAction, onSaved?: () => void) => void;
};

export function Badge({ item }: { item: StaffFacts }) {
  switch (urgency(item)) {
    case 2:
      return (
        <span className="pill confirmed">
          <Icon name="alert" />
          Urgent
        </span>
      );
    case 1:
      return <span className="pill flag">AI flagged</span>;
    default:
      return null;
  }
}

export function Vote({ item, actions }: { item: Item; actions: Actions }) {
  return (
    <button
      className={`vote${item.hasVoted ? " sel" : ""}`}
      aria-label={`Upvote ${item.title}`}
      aria-pressed={item.hasVoted}
      disabled={actions.busy || item.archived}
      onClick={() => actions.save({ type: "vote", key: item.key, voted: !item.hasVoted })}
    >
      <Icon name="up" />
      {item.voters.length}
    </button>
  );
}

export function GroupDetail({
  group,
  reports,
  origin,
  actions,
  openReport,
  notify,
}: {
  group: StaffGroup;
  reports: StaffReport[];
  origin: { label: string; href: string };
  actions: Actions;
  openReport: (report: StaffReport) => void;
  notify: (text: string) => void;
}) {
  const [note, setNote] = useState("");
  const { key, archived, linear, lane } = group;
  const { busy, save } = actions;
  const flag = urgency(group);
  const leave = () => window.location.assign(origin.href);
  function split(report: StaffReport) {
    save({ type: "split", reference: report.reference }, () => {
      if (reports.length === 2) {
        window.location.assign(archived ? "/inbox?archived=1" : "/inbox");
        return;
      }
      notify(`Report split out.${linear ? ` Still linked to ${linear.identifier}.` : ""}`);
    });
  }

  return (
    <>
      <div className="bar between intro">
        <button className="plain" data-a="back" onClick={leave}>
          <Icon name="back" /> Back to {origin.label}
        </button>
        <button
          disabled={busy}
          onClick={() =>
            save(
              {
                type: "archive",
                references: group.references,
                archived: !archived,
              },
              leave
            )
          }
        >
          {archived ? "Unarchive" : "Archive"}
        </button>
      </div>
      <div className="cap">Feedback group</div>
      <h1 style={{ marginTop: 6 }}>{group.title}</h1>
      <div className="sub">{groupSummary(reports)}</div>
      <div className="pair">
        <div>
          <div className="zone">
            <h3>Member reports</h3>
            {reports.map((report) => (
              <div className="chunk" key={report.reference}>
                <div>
                  <button className="plain" onClick={() => openReport(report)}>
                    {report.title}
                  </button>
                  <small>
                    {firmLabel(report.firmName)} · {report.reference} ·{" "}
                    {report.acknowledgedBy ? `Acknowledged by ${report.acknowledgedBy}` : "● Unread"}
                  </small>
                </div>
                <Badge item={report} />
                <Vote item={report} actions={actions} />
                {!archived && (
                  <button className="short" disabled={busy} onClick={() => split(report)}>
                    Split out
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="zone">
            <h3>Private discussion</h3>
            {group.notes.map(({ author, body }, i) => (
              <p key={i}>
                <b>{author}</b> · {body}
              </p>
            ))}
            {!archived && (
              <form
                className="bar"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (note.trim() && !busy) save({ type: "note", key, body: note.trim() }, () => setNote(""));
                }}
              >
                <input
                  aria-label="Private note"
                  placeholder="Leave a private note"
                  style={{ flex: 1 }}
                  value={note}
                  maxLength={240}
                  disabled={busy}
                  onChange={(e) => setNote(e.target.value)}
                />
                <button disabled={busy || !note.trim()}>Add note</button>
              </form>
            )}
          </div>
        </div>
        <div className="side">
          <div className="zone">
            <h3>Staff support</h3>
            <div className="bar">
              <Vote item={group} actions={actions} /> {group.voters.length === 1 ? "supporter" : "supporters"}
            </div>
          </div>
          <div className="zone">
            <h3>Urgency</h3>
            {flag > 0 && (
              <div>
                <Badge item={group} />
              </div>
            )}
            {archived && !flag && <small>No urgency flag</small>}
            {!archived && flag < 2 && (
              <button
                className={flag === 1 ? "solid" : undefined}
                disabled={busy}
                onClick={() => save({ type: "urgency", key, urgent: true })}
              >
                {flag === 1 ? "Confirm urgency" : "Request urgent review"}
              </button>
            )}
            {!archived && flag > 0 && (
              <button disabled={busy} onClick={() => save({ type: "urgency", key, urgent: false })}>
                {flag === 1 ? "Dismiss flag" : "Clear urgency"}
              </button>
            )}
          </div>
          <div className="zone">
            <h3>Product decision</h3>
            <select
              aria-label="Stage"
              value={flag && lane === "needs_decision" ? "urgent" : lane}
              disabled={busy || archived || !!linear}
              onChange={(event) => {
                const next = event.target.value;
                if (next === "urgent" || isOwnerLane(next)) save({ type: "stage", key, lane: next });
              }}
            >
              {BOARD_COLUMNS.map((value) => (
                <option key={value} value={value} disabled={value !== "urgent" && !isOwnerLane(value)}>
                  {COLUMN_LABEL[value]}
                </option>
              ))}
            </select>
            {linear ? (
              <small>
                Linear ·{" "}
                <a href={linear.url} target="_blank" rel="noreferrer">
                  {linear.identifier}
                </a>
                {linear.stateName && ` · ${linear.stateName}`}
              </small>
            ) : (
              <small>No Linear issue</small>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
