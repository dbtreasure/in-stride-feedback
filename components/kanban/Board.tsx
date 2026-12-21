"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useCallback, useMemo, useRef, useState, type DragEvent } from "react";
import {
  BOARD_COLUMNS,
  BOARD_SORTS,
  COLUMN_LABEL,
  LANE_LABEL,
  OWNER_LANES,
  SORT_LABEL,
  boardSummary,
  columnOf,
  demandLabel,
  detailHref,
  isBoardSort,
  isOwnerLane,
  matchesQuery,
  revenueLabel,
  sortItems,
  urgency,
  type BoardColumn,
  type BoardSort,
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
import { savedHandoffKeys } from "@/lib/linear/eligibility";
import { HandoffFlow, HandoffStart, HandoffStep } from "./HandoffSelection";
import { LinearMark } from "./LinearMark";
import { Profiles } from "./Profiles";
import { ReviewChanges, UrgentCue } from "./ReviewChanges";

/** The board's address with this filter and sort. */
function boardHref(filter: { group: string | null; query: string; sort: BoardSort }): string {
  const params = new URLSearchParams();
  if (filter.group) params.set("group", filter.group);
  if (filter.query.trim()) params.set("q", filter.query.trim());
  if (filter.sort !== "newest") params.set("sort", filter.sort);
  const search = params.toString();
  return search ? `/kanban?${search}` : "/kanban";
}

const ICONS = {
  group: "M12 3 2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
  alert: "M12 3 2 20h20z M12 9v4 M12 16v.3",
  up: "m5 15 7-7 7 7",
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
} as const;

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/** AI flagged, or urgent once a staff member confirmed it. The two never look alike. */
function UrgencyBadge({ item }: { item: WorkItem }) {
  const level = urgency(item);
  if (level === 0) return null;
  return level === 2 ? (
    <span className="kb-badge kb-confirmed" data-testid="work-item-urgent" title="Urgency confirmed by staff">
      <Icon name="alert" />
      Urgent
    </span>
  ) : (
    <span
      className="kb-badge kb-flag"
      data-testid="work-item-ai-flagged"
      title="Flagged by AI · not confirmed"
    >
      AI flagged
    </span>
  );
}

/** "9 reports · 8 firms" for a group; "Firm · ESQ-…" for a single report. */
function summaryOf(item: WorkItem): string {
  if (item.kind === "group") return demandLabel(item.counts);
  const report = item.reports[0];
  return `${report?.firmName ?? "No firm"} · ${report?.reference ?? ""}`;
}

export function Board({
  items,
  groups,
  group,
  initialQuery,
  initialSort,
}: {
  items: WorkItem[];
  /** The approved feedback groups on the board, for a filter given in the address. */
  groups: { id: string; title: string }[];
  /** The feedback group the board is filtered to. Null for all work. */
  group: string | null;
  initialQuery: string;
  initialSort: BoardSort;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [sort, setSort] = useState<BoardSort>(initialSort);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState<{ key: string; from: OwnerLane } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<BoardColumn | null>(null);
  const lanes = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (busy || dragging || reviewing || creating || profile) return;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      const response = await fetch("/api/kanban", { cache: "no-store" }).catch(() => null);
      if (!response?.ok) return;
      const latest = await response.json().catch(() => null);
      if (latest?.items && JSON.stringify(latest.items) !== JSON.stringify(items)) router.refresh();
    };
    const timer = setInterval(check, 5000);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [busy, dragging, reviewing, creating, profile, items, router]);

  const send = useCallback(
    async (method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<boolean> => {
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
    []
  );

  const move = useCallback(
    async (key: string, lane: OwnerLane | "urgent") => {
      const item = items.find((candidate) => candidate.key === key);
      if (!item || columnOf(item) === lane) return;
      // An earlier "saved" or "discarded" confirmation no longer describes the board.
      setNotice(null);
      if (!(await send("POST", "/api/staff", { type: "stage", key, lane }))) return;
      setHeld(lane === "not_now" && isOwnerLane(item.lane) ? { key, from: item.lane } : null);
      router.refresh();
    },
    [items, router, send]
  );

  async function vote(item: WorkItem) {
    if (await send("POST", "/api/staff", { type: "vote", key: item.key, voted: !item.hasVoted }))
      router.refresh();
  }

  const proposals = useMemo(() => (profile !== null ? previewProfile(items, profile) : []), [profile, items]);
  const shown = useMemo(() => withPreview(items, proposals), [items, proposals]);
  const visible = useMemo(
    () => shown.filter((item) => (group === null || item.groupId === group) && matchesQuery(item, query)),
    [shown, group, query]
  );
  // What the filter and search show, from the same items the changes are worked out from.
  const visibleKeys = useMemo(
    () => (group !== null || query.trim() !== "" ? new Set(visible.map((item) => item.key)) : undefined),
    [visible, group, query]
  );
  const savedKeys = useMemo(() => savedHandoffKeys(items, visibleKeys), [items, visibleKeys]);
  const pending = useMemo(
    () => pendingChanges(items, proposals, visibleKeys),
    [items, proposals, visibleKeys]
  );
  const previewed = visible.filter((item) => item.proposal !== null).length;
  // With a filter hiding some of them, the line counts what Review changes will list.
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
    setNotice(`${count} ${count === 1 ? "change" : "changes"} saved in In Stride. Nothing was sent on.`);
  }

  async function discardChanges() {
    if (drafts > 0 && !(await send("DELETE", "/api/kanban/drafts"))) return;
    setProfile(null);
    setHeld(null);
    setReviewing(false);
    setNotice("Changes discarded. Nothing was saved.");
    router.refresh();
  }

  const inColumn = (column: BoardColumn) =>
    sortItems(
      visible.filter((item) => columnOf(item) === column),
      sort
    );
  const drafts = items.filter((item) => item.draft).length;
  const filtered = group !== null || query.trim() !== "";
  const groupTitle = groups.find((candidate) => candidate.id === group)?.title;

  function onQuery(value: string) {
    setQuery(value);
    // Kept in the address so the search survives a reload and a visit to a report.
    window.history.replaceState(null, "", boardHref({ group, query: value, sort }));
  }

  function onSort(value: BoardSort) {
    setSort(value);
    window.history.replaceState(null, "", boardHref({ group, query, sort: value }));
  }

  /** Where a card dropped on this column goes. Urgent holds work that still needs a decision. */
  const laneFor = (column: BoardColumn): OwnerLane | "urgent" | null =>
    column === "urgent" ? "urgent" : isOwnerLane(column) ? column : null;

  function onDrop(event: DragEvent, column: BoardColumn) {
    event.preventDefault();
    setOver(null);
    const key = dragging;
    setDragging(null);
    const lane = laneFor(column);
    if (key && lane) void move(key, lane);
  }

  function card(item: ShownItem) {
    const first = item.reports[0];
    if (!first) return null;
    const movable = !item.locked;
    // Saved in Backlog or To do with no issue yet: one can be created from here, without moving it.
    const creatable = !item.proposal && savedKeys.some((saved) => saved.key === item.key);
    const canVote = item.hasVoted !== undefined;
    const votes = (
      <>
        <Icon name="up" />
        {item.internalUpvotes}
      </>
    );
    const votesTitle =
      item.kind === "group"
        ? "Staff supporters across the group and its reports, each counted once. Not customer demand."
        : "Staff supporters. Not customer demand.";
    return (
      <article
        key={item.key}
        className={`kb-card${item.draft || item.proposal ? " kb-proposed" : ""}`}
        data-testid="work-item"
        data-key={item.key}
        data-report={first.reference}
        data-kind={item.kind}
        data-draft={item.draft ? "true" : undefined}
        data-preview={item.proposal?.profile}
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
        {urgency(item) > 0 && (
          <div>
            <UrgencyBadge item={item} />
          </div>
        )}
        <Link
          href={
            detailHref(item) +
            (item.groupId ? "&" : "?") +
            "back=" +
            encodeURIComponent(boardHref({ group, query, sort }))
          }
          className="kb-card-title"
          data-testid="work-item-title"
          draggable={false}
        >
          {item.kind === "group" && <Icon name="group" />}
          {item.title}
        </Link>
        <small data-testid="work-item-demand">
          {summaryOf(item)}
          {profile === "revenue" ? (
            <>
              {" · "}
              <span data-testid="work-item-revenue">{revenueLabel(item.counts)}</span>
            </>
          ) : null}
        </small>
        {(item.draft || item.proposal) && (
          <small className="kb-origin" data-testid="work-item-origin">
            {item.proposal
              ? `Preview · ${PROFILE_LABEL[item.proposal.profile]} · Not saved`
              : `Draft · ${LANE_LABEL[item.lane]} · Not confirmed`}
          </small>
        )}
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
        <div className="kb-card-foot">
          {canVote ? (
            <button
              type="button"
              className={`kb-vote${item.hasVoted ? " kb-sel" : ""}`}
              aria-pressed={item.hasVoted}
              aria-label={`Upvote ${item.title}`}
              title={votesTitle}
              data-testid="work-item-upvotes"
              disabled={busy}
              onClick={() => void vote(item)}
            >
              {votes}
            </button>
          ) : (
            <span
              className={`kb-vote${item.hasVoted ? " kb-sel" : ""}`}
              title={votesTitle}
              aria-label={`${item.internalUpvotes} staff ${
                item.internalUpvotes === 1 ? "supporter" : "supporters"
              }`}
              data-testid="work-item-upvotes"
            >
              {votes}
            </span>
          )}
          {item.linear ? <LinearMark link={item.linear} /> : item.unread ? <small>● Unread</small> : null}
        </div>
        {movable ? (
          <select
            className="kb-move"
            aria-label={`Move ${item.title}`}
            data-testid="work-item-move"
            value={columnOf(item)}
            disabled={busy}
            onChange={(event) => {
              if (event.target.value === "urgent" || isOwnerLane(event.target.value))
                void move(item.key, event.target.value);
            }}
          >
            <option value="urgent">Urgent</option>
            {OWNER_LANES.map((lane) => (
              <option key={lane} value={lane}>
                {LANE_LABEL[lane]}
              </option>
            ))}
          </select>
        ) : (
          <small className="kb-fixed" data-testid="work-item-locked">
            Follows delivery status
          </small>
        )}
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
      </article>
    );
  }

  const scroll = (direction: 1 | -1) => {
    const box = lanes.current;
    if (!box) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollBy({
      left: direction * Math.max(175, box.clientWidth * 0.8),
      behavior: smooth ? "smooth" : "auto",
    });
  };

  return (
    <>
      <div className="kb-intro">
        <div className="kb-bar">
          <h1>Kanban</h1>
          <span className="kb-dim" data-testid="board-summary" aria-live="polite">
            {boardSummary(visible)}
            {outside > 0
              ? ` · ${pending.length} to review, not saved · ${
                  pending.length - outside
                } shown, ${outside} outside the current filter`
              : previewed > 0 && ` · ${previewed} previewed, not saved`}
          </span>
        </div>
        <div className="kb-bar">
          <button type="button" className="kb-btn" aria-label="Earlier columns" onClick={() => scroll(-1)}>
            ←
          </button>
          <button type="button" className="kb-btn" aria-label="Later columns" onClick={() => scroll(1)}>
            →
          </button>
        </div>
      </div>

      <div className="kb-bar kb-toolbar">
        <label className="kb-search">
          <Icon name="search" />
          <input
            type="search"
            aria-label="Search the board"
            placeholder="Search reports or firms"
            maxLength={100}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </label>
        <select
          className="kb-btn"
          aria-label="Sort"
          data-testid="board-sort"
          value={sort}
          onChange={(event) => {
            if (isBoardSort(event.target.value)) onSort(event.target.value);
          }}
        >
          {BOARD_SORTS.map((option) => (
            <option key={option} value={option}>
              {SORT_LABEL[option]}
            </option>
          ))}
        </select>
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
          <HandoffFlow
            items={items}
            keys={[creating]}
            back="Back to board"
            onClosed={() => setCreating(null)}
          />
        )}
      </div>

      {sort !== "newest" && (
        <p className="kb-dim kb-sortnote" data-testid="board-sort-note">
          Sorted by {SORT_LABEL[sort].toLowerCase()} for viewing. Votes are staff support, counted once per
          staff member; they change no lane, profile or customer figure.
        </p>
      )}

      {(filtered || notice || error || held || drafts > 0 || profile !== null) && (
        <div className="kb-bar kb-status" data-testid="board-help">
          {error && (
            <span className="kb-error" role="alert">
              {error}
            </span>
          )}
          {notice && (
            <span role="status" data-testid="board-notice">
              {notice}
            </span>
          )}
          {filtered && (
            <>
              <span data-testid="board-filter">
                {visible.length} shown{groupTitle ? ` · ${groupTitle}` : ""}
              </span>
              <button
                type="button"
                className="kb-plain"
                onClick={() => {
                  setQuery("");
                  router.replace(boardHref({ group: null, query: "", sort }), { scroll: false });
                }}
              >
                Clear filters ×
              </button>
            </>
          )}
          {held && (
            <>
              <span>Declined. Nothing was sent on.</span>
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
          {(drafts > 0 || profile !== null) && (
            <button type="button" className="kb-plain" disabled={busy} onClick={() => void discardChanges()}>
              {drafts > 0 ? "Discard drafts" : "Stop previewing"}
            </button>
          )}
        </div>
      )}

      {profile !== null && (
        <div
          className="kb-preview"
          data-testid="preview-summary"
          aria-label={`${PROFILE_LABEL[profile]} preview`}
        >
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

      {items.length > 0 && visible.length === 0 ? (
        <div className="kb-no-match" data-testid="board-no-match">
          No work items match these filters.
        </div>
      ) : (
        <div
          className="kb-board"
          data-testid="board-lanes"
          ref={lanes}
          tabIndex={0}
          role="group"
          aria-label="Board columns"
        >
          {BOARD_COLUMNS.map((column, stage) => {
            const own = inColumn(column);
            const droppable = dragging !== null && laneFor(column) !== null;
            return (
              <section
                key={column}
                className={`kb-col${over === column ? " kb-over" : ""}`}
                data-stage={stage}
                data-lane={column}
                data-testid="board-lane"
                aria-label={COLUMN_LABEL[column]}
                onDragOver={(event) => {
                  if (!droppable) return;
                  event.preventDefault();
                  setOver(column);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
                }}
                onDrop={(event) => onDrop(event, column)}
              >
                <h3>
                  <span className="kb-mark" />
                  {COLUMN_LABEL[column]}
                  <span className="kb-count">{own.length}</span>
                </h3>
                {own.map(card)}
                {own.length === 0 && <small className="kb-none">No items</small>}
              </section>
            );
          })}
        </div>
      )}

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
    </>
  );
}
