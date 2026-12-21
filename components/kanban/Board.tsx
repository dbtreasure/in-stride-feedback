"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import {
  LANE_LABEL,
  boardSummary,
  demandLabel,
  isOwnerLane,
  matchesQuery,
  originLabel,
  revenueLabel,
  upvotesLabel,
  type BoardLane,
  type BoardViewer,
  type OwnerLane,
  type WorkItem,
} from "@/lib/kanban/view";
import {
  PROFILE_LABEL,
  pendingChanges,
  previewProfile,
  scopeLabel,
  withPreview,
  type Profile,
  type ShownItem,
} from "@/lib/prioritization/profiles";
import { PRIORITY_LABEL, isLinearPriority } from "@/lib/linear/port";
import { BoardActionsContext, type BoardActions } from "./actions";
import { savedHandoffKeys } from "@/lib/linear/eligibility";
import { HandoffFlow, HandoffStart, HandoffStep } from "./HandoffSelection";
import { LinearMark } from "./LinearMark";
import { Profiles } from "./Profiles";
import { ReviewChanges, UrgentCue } from "./ReviewChanges";

/** The lanes drawn as columns. Completed work is listed under the board. */
const COLUMNS = ["needs_decision", "not_now", "backlog", "to_do", "in_progress"] as const;
type Column = (typeof COLUMNS)[number];

const EMPTY_TEXT: Record<Column, string> = {
  needs_decision: "Nothing is waiting for a decision.",
  not_now: "Hold work here. Nothing is sent on.",
  backlog: "No items",
  to_do: "No items",
  in_progress: "No items",
};

/** The board's address with this filter, and this report open over it. */
function boardHref(filter: { group: string | null; query: string }, report: string | null): string {
  const params = new URLSearchParams();
  if (filter.group) params.set("group", filter.group);
  if (filter.query.trim()) params.set("q", filter.query.trim());
  if (report) params.set("report", report);
  const search = params.toString();
  return search ? `/kanban?${search}` : "/kanban";
}

function Figures({ item }: { item: WorkItem }) {
  return (
    <>
      <small data-testid="work-item-demand">
        {demandLabel(item.counts)}
        <br />
        <span data-testid="work-item-revenue">{revenueLabel(item.counts)}</span>
      </small>
      {item.urgent && <UrgentCue testId="work-item-urgent" />}
      <small data-testid="work-item-upvotes">{upvotesLabel(item.internalUpvotes)}</small>
    </>
  );
}

export function Board({
  items,
  viewer,
  groups,
  group,
  initialQuery,
  openReference,
  children,
}: {
  items: WorkItem[];
  viewer: BoardViewer;
  /** The approved feedback groups on the board, for the filter. */
  groups: { id: string; title: string }[];
  /** The feedback group the board is filtered to. Null for all work. */
  group: string | null;
  initialQuery: string;
  /** The report open over the board, if any. */
  openReference: string | null;
  /** The open report's dialog. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const owner = viewer === "product_owner";
  const [query, setQuery] = useState(initialQuery);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState<{ key: string; from: OwnerLane } | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Column | null>(null);
  const completedId = useId();
  // The prioritization profile being previewed. Kept here only: a preview saves nothing.
  const [profile, setProfile] = useState<Profile | null>(null);
  const [reviewing, setReviewing] = useState(false);
  /** The key of the saved work item whose Linear issue is being created from its card. */
  const [creating, setCreating] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The board a save was made from. Once a newer board arrives, the saved preview is taken down.
  const [savedFrom, setSavedFrom] = useState<WorkItem[] | null>(null);
  if (savedFrom !== null && savedFrom !== items) {
    setSavedFrom(null);
    setProfile(null);
  }

  const filter = useMemo(() => ({ group, query }), [group, query]);
  const hrefFor = (reference: string | null) => boardHref(filter, reference);

  // When a report closes, focus goes back to the card it was opened from,
  // without moving the board.
  const lastOpen = useRef<string | null>(openReference);
  useEffect(() => {
    const previous = lastOpen.current;
    lastOpen.current = openReference;
    if (previous && !openReference) {
      document
        .querySelector<HTMLElement>(`[data-report="${CSS.escape(previous)}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [openReference]);

  const send = useCallback(
    async (method: "POST" | "DELETE", path: string, body?: unknown): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const response = await fetch(path, {
          method,
          headers: body === undefined ? undefined : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (response.ok) return true;
        const answer = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(answer?.error?.message ?? "The board could not be changed right now. Please try again.");
        return false;
      } catch {
        setError("The board could not be changed right now. Please try again.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const move = useCallback(
    async (key: string, lane: OwnerLane) => {
      const item = items.find((candidate) => candidate.key === key);
      if (!item || item.lane === lane) {
        if (openReference) router.replace(boardHref(filter, null), { scroll: false });
        return;
      }
      // An earlier "saved" or "discarded" confirmation no longer describes the board.
      setNotice(null);
      if (!(await send("POST", "/api/kanban/placements", { item: key, lane }))) return;
      setHeld(lane === "not_now" && isOwnerLane(item.lane) ? { key, from: item.lane } : null);
      if (openReference) router.replace(boardHref(filter, null), { scroll: false });
      else router.refresh();
    },
    [filter, items, openReference, router, send],
  );

  const actions = useMemo<BoardActions | null>(() => (owner ? { move, busy } : null), [owner, move, busy]);

  const proposals = useMemo(
    () => (owner && profile !== null ? previewProfile(items, profile) : []),
    [owner, profile, items],
  );
  const shown = useMemo(() => withPreview(items, proposals), [items, proposals]);
  const visible = useMemo(
    () => shown.filter((item) => (group === null || item.groupId === group) && matchesQuery(item, query)),
    [shown, group, query],
  );
  // What the filter and search show, from the same items the changes are worked out from.
  const visibleKeys = useMemo(
    () => (group !== null || query.trim() !== "" ? new Set(visible.map((item) => item.key)) : undefined),
    [visible, group, query],
  );
  const savedKeys = useMemo(() => (owner ? savedHandoffKeys(items, visibleKeys) : []), [owner, items, visibleKeys]);
  const pending = useMemo(
    () => (owner ? pendingChanges(items, proposals, visibleKeys) : []),
    [owner, items, proposals, visibleKeys],
  );
  const previewed = visible.filter((item) => item.proposal !== null).length;
  // With a filter hiding some of them, the line under the heading counts what Review changes will list.
  const outside = pending.filter((change) => change.outsideFilter).length;
  const titleOf = new Map(items.map((item) => [item.key, item.title]));
  const urgentKeys = new Set(items.filter((item) => item.urgent).map((item) => item.key));
  const urgentPreviewed = proposals.filter((proposal) => urgentKeys.has(proposal.key)).length;

  async function saveChanges() {
    const count = pending.length;
    const saved = await send("POST", "/api/kanban/changes", {
      profile,
      expected: proposals.map((proposal) => ({ item: proposal.key, lane: proposal.lane })),
    });
    // Saved or refused as out of date, the board is read again.
    router.refresh();
    if (!saved) return;
    // The preview stays up until the saved board arrives, so no card jumps back in between.
    setSavedFrom(items);
    setHeld(null);
    setReviewing(false);
    setNotice(
      `${count} ${count === 1 ? "change" : "changes"} saved in In Stride. Nothing was sent on.`,
    );
  }

  async function discardChanges() {
    if (drafts > 0 && !(await send("DELETE", "/api/kanban/drafts"))) return;
    setProfile(null);
    setHeld(null);
    setReviewing(false);
    setNotice("Changes discarded. Nothing was saved.");
    router.refresh();
  }

  // Work awaiting a decision lists what has an urgent review request first.
  // The other lanes keep the order the owner or an applied profile gave them.
  const inLane = (lane: BoardLane) => {
    const own = visible.filter((item) => item.lane === lane);
    if (lane !== "needs_decision") return own;
    return [...own.filter((item) => item.urgent), ...own.filter((item) => !item.urgent)];
  };
  const completed = inLane("completed");
  const drafts = items.filter((item) => item.draft).length;
  const filtered = group !== null || query.trim() !== "";
  const groupTitle = groups.find((candidate) => candidate.id === group)?.title;

  function onQuery(value: string) {
    setQuery(value);
    // Kept in the address so the filter survives a report opening, closing and a reload.
    window.history.replaceState(null, "", boardHref({ group, query: value }, openReference));
  }

  function onDrop(event: DragEvent, lane: Column) {
    event.preventDefault();
    setOver(null);
    const key = dragging;
    setDragging(null);
    if (key && isOwnerLane(lane)) void move(key, lane);
  }

  const droppable = (lane: Column) => owner && dragging !== null && isOwnerLane(lane);

  function card(item: ShownItem) {
    const first = item.reports[0];
    if (!first) return null;
    if (owner && item.linear) {
      // Linked: the identifier opens Linear; the card body still opens the report.
      const priority = isLinearPriority(item.linear.priority) ? item.linear.priority : 0;
      return (
        <div key={item.key} className="kb-issue-wrap">
          <LinearMark link={item.linear} />
          <Link
            href={hrefFor(first.reference)}
            scroll={false}
            className="kb-ticket kb-linked"
            data-testid="work-item"
            data-key={item.key}
            data-report={first.reference}
            aria-haspopup="dialog"
            draggable={false}
          >
            {/* The issue's own title, as Linear holds it. */}
            <strong>{item.linear.title}</strong>
            <small data-testid="work-item-demand">
              {PRIORITY_LABEL[priority]}
              {priority === 0 ? "" : " priority"} · {demandLabel(item.counts)}
            </small>
          </Link>
        </div>
      );
    }
    if (owner) {
      const movable = !item.locked;
      // Saved in Backlog or To do with no issue yet: one can be created from here, without moving it.
      const creatable = !item.proposal && savedKeys.some((saved) => saved.key === item.key);
      return (
        <Fragment key={item.key}>
        <Link
          href={hrefFor(first.reference)}
          scroll={false}
          className={`kb-ticket${item.draft || item.proposal ? " kb-proposed" : ""}`}
          data-testid="work-item"
          data-key={item.key}
          data-report={first.reference}
          data-draft={item.draft ? "true" : undefined}
          data-preview={item.proposal?.profile}
          aria-haspopup="dialog"
          draggable={movable}
          onDragStart={(event) => {
            if (!movable) return;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", item.key);
            setDragging(item.key);
          }}
          onDragEnd={() => {
            setDragging(null);
            setOver(null);
          }}
        >
          <span className="kb-origin">
            {item.proposal ? `Preview · ${PROFILE_LABEL[item.proposal.profile]} · Not saved` : originLabel(item)}
          </span>
          <strong>{item.title}</strong>
          <Figures item={item} />
          {item.proposal && (
            <small className="kb-noissue" data-testid="work-item-reason">
              {item.proposal.reason}
            </small>
          )}
          {profile !== null && item.fixed !== null && (
            <small className="kb-fixed" data-testid="work-item-fixed">
              {item.fixed === "hand" ? "Placed by hand" : "Follows delivery status"} · Profiles leave it here
            </small>
          )}
        </Link>
        {creatable && (
          <button
            type="button"
            className="kb-plain kb-create"
            data-testid="create-issue"
            onClick={() => setCreating(item.key)}
          >
            Create Linear issue…
          </button>
        )}
        </Fragment>
      );
    }
    return (
      <section key={item.key} className="kb-unit" data-testid="work-item" data-key={item.key}>
        <div className="kb-unit-head">
          <span className="kb-origin">{item.kind === "group" ? "Approved group" : "Single report"}</span>
          {item.linear && <LinearMark link={item.linear} />}
          <strong>{item.title}</strong>
          <Figures item={item} />
        </div>
        {item.reports.map((report) => (
          <Link
            key={report.reference}
            href={hrefFor(report.reference)}
            scroll={false}
            className="kb-evidence-row"
            data-report={report.reference}
            aria-haspopup="dialog"
            aria-label={`Report ${report.reference} · ${report.firmName ?? "No firm"}${report.urgent ? " · Urgent review requested" : ""}`}
          >
            <span>{report.reference}</span>
            {report.firmName ?? "No firm"}
            {report.urgent && <em className="kb-flag">Urgent</em>}
          </Link>
        ))}
      </section>
    );
  }

  return (
    <BoardActionsContext.Provider value={actions}>
      <div className="kb-tools">
        <div className="kb-scope-head">
          <h2>{owner && !filtered ? "Decide what’s next" : (groupTitle ?? "All work")}</h2>
          <p className="kb-dim" data-testid="board-summary" aria-live="polite">
            {boardSummary(visible, viewer)}
            {outside > 0
              ? ` · ${pending.length} to review, not saved · ${pending.length - outside} shown, ${outside} outside the current filter`
              : previewed > 0 && ` · ${previewed} previewed, not saved`}
          </p>
        </div>
        <div className="kb-scope-actions">
          <input
            className="kb-query"
            type="search"
            aria-label="Search the board"
            placeholder="Search reports or firms"
            maxLength={100}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
          {groups.length > 0 && (
            <select
              className="kb-control kb-area"
              aria-label="Filter board by feedback group"
              value={group ?? ""}
              onChange={(event) =>
                router.replace(boardHref({ group: event.target.value || null, query }, null), { scroll: false })
              }
            >
              <option value="">All work</option>
              {groups.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.title}
                </option>
              ))}
            </select>
          )}
          {filtered && (
            <button
              type="button"
              className="kb-plain"
              onClick={() => {
                setQuery("");
                router.replace("/kanban", { scroll: false });
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        {owner && (
          <div className="kb-line kb-decisions">
            <Profiles
              items={items}
              visibleKeys={visibleKeys}
              profile={profile}
              onChoose={(chosen) => {
                setProfile(chosen);
                setSavedFrom(null);
                setHeld(null);
                setNotice(null);
              }}
            />
            <button
              type="button"
              className="kb-control kb-primary"
              data-testid="review-button"
              disabled={pending.length === 0}
              onClick={() => {
                setError(null);
                setNotice(null);
                setReviewing(true);
              }}
            >
              Review changes{pending.length > 0 && ` (${pending.length})`}
            </button>
            <HandoffStart
              items={items}
              keys={savedKeys}
              label={`Create Linear issues… (${savedKeys.length})`}
              testId="create-issues"
              back="Back to board"
            />
            {/* One card's handoff, held here so it outlives the card being redrawn as linked. */}
            {creating !== null && (
              <HandoffFlow items={items} keys={[creating]} back="Back to board" onClosed={() => setCreating(null)} />
            )}
            {notice && (
              <span className="kb-notice" role="status" data-testid="board-notice">
                {notice}
              </span>
            )}
          </div>
        )}
      </div>

      {owner && profile !== null && (
        <div className="kb-preview" data-testid="preview-summary" aria-label={`${PROFILE_LABEL[profile]} preview`}>
          {proposals[0] ? (
            <p className="kb-winner" data-testid="preview-first">
              <span className="kb-origin">First by {profile} · Preview, not saved</span>
              <strong>{titleOf.get(proposals[0].key)}</strong>
              <span>{proposals[0].figure}</span>
              {urgentKeys.has(proposals[0].key) && <UrgentCue testId="preview-urgent" />}
            </p>
          ) : (
            <p className="kb-winner">Nothing for this profile to order.</p>
          )}
          {urgentPreviewed > 0 && (
            <p className="kb-urgent-count" data-testid="preview-urgent-count">
              <UrgentCue testId="preview-urgent-count-cue" /> {urgentPreviewed} urgent in this preview
            </p>
          )}
          {proposals.length > 1 && (
            <ol start={2}>
              {proposals.slice(1).map((proposal) => (
                <li key={proposal.key}>
                  <b>{titleOf.get(proposal.key)}</b> · {proposal.figure}
                  {urgentKeys.has(proposal.key) && (
                    <>
                      {" "}
                      <UrgentCue testId="preview-urgent" />
                    </>
                  )}
                </li>
              ))}
            </ol>
          )}
          {pending.some((change) => change.outsideFilter) && (
            <p className="kb-scope" data-testid="preview-scope">
              {scopeLabel(pending)}. Review changes lists them all.
            </p>
          )}
        </div>
      )}

      <div className="kb-lanes" data-testid="board-lanes">
        <div className="kb-source">In Stride · Feedback</div>
        <div className="kb-source">Planned and in delivery</div>
        {items.length > 0 && visible.length === 0 ? (
          <div className="kb-no-match" data-testid="board-no-match">
            No work items match these filters.
          </div>
        ) : (
          COLUMNS.map((lane, column) => {
            const own = inLane(lane);
            return (
              <section
                key={lane}
                className={`kb-lane${over === lane ? " kb-over" : ""}`}
                data-col={column}
                data-lane={lane}
                data-testid="board-lane"
                aria-label={LANE_LABEL[lane]}
                onDragOver={(event) => {
                  if (!droppable(lane)) return;
                  event.preventDefault();
                  setOver(lane);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
                }}
                onDrop={(event) => onDrop(event, lane)}
              >
                <h3>
                  <span className="kb-dot" />
                  {LANE_LABEL[lane]} <span className="kb-n">{own.length}</span>
                </h3>
                {own.map(card)}
                {own.length === 0 && (
                  <div className="kb-empty">
                    {items.length === 0 && lane === "needs_decision"
                      ? "No work items yet. Approve a feedback group, or let a report stand alone, in the Inbox."
                      : EMPTY_TEXT[lane]}
                  </div>
                )}
                {lane === "in_progress" && <span className="kb-hint">Follows delivery status</span>}
              </section>
            );
          })
        )}
      </div>

      <footer className="kb-footer">
        <button
          type="button"
          className="kb-plain"
          aria-expanded={showCompleted}
          aria-controls={completedId}
          onClick={() => setShowCompleted((shown) => !shown)}
        >
          {showCompleted ? "▾" : "▸"} Recently completed · {completed.length}
        </button>
        <small className="kb-help" data-testid="board-help">
          {error && (
            <span className="kb-error" role="alert">
              {error}{" "}
            </span>
          )}
          {owner && held && (
            <>
              Saved in Not now. Nothing was sent on.{" "}
              <button
                type="button"
                className="kb-plain"
                disabled={busy}
                onClick={async () => {
                  if (await send("POST", "/api/kanban/placements", { item: held.key, lane: held.from })) {
                    setHeld(null);
                    router.refresh();
                  }
                }}
              >
                Undo
              </button>
            </>
          )}
          {owner && (drafts > 0 || profile !== null) && (
            <button type="button" className="kb-plain" disabled={busy} onClick={() => void discardChanges()}>
              {drafts > 0 ? "Discard drafts" : "Stop previewing"}
            </button>
          )}
          {!error && !(owner && (held || drafts > 0 || profile !== null)) &&
            (owner ? "Drag a card, or open it to choose a destination." : "Open a report to review its evidence.")}
        </small>
      </footer>
      <div className="kb-finished" id={completedId} hidden={!showCompleted} data-testid="board-completed">
        {showCompleted && completed.length === 0 && <small>No completed work yet.</small>}
        {showCompleted &&
          completed.map((item) => {
            const first = item.reports[0];
            if (!first) return null;
            const done = (
              <Link
                key={item.key}
                href={hrefFor(first.reference)}
                scroll={false}
                className="kb-control"
                data-testid="work-item"
                data-key={item.key}
                data-report={first.reference}
                aria-haspopup="dialog"
              >
                ✓ {item.title}
              </Link>
            );
            return item.linear ? (
              <div key={item.key} className="kb-line kb-finished-row">
                <LinearMark link={item.linear} />
                {done}
              </div>
            ) : (
              done
            );
          })}
      </div>
      {children}
      {owner && (
        <ReviewChanges
          open={reviewing}
          changes={pending}
          busy={busy}
          error={reviewing ? error : null}
          onSave={() => void saveChanges()}
          onDiscard={() => void discardChanges()}
          onClose={() => setReviewing(false)}
          handoff={(reviewed) => <HandoffStep items={items} reviewed={reviewed} />}
        />
      )}
    </BoardActionsContext.Provider>
  );
}
