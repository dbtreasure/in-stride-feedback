"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Icon } from "@/components/in-stride/Icon";
import { staffAction } from "@/lib/staff/client";
import type { StaffData } from "@/lib/staff/types";
import { firmLabel } from "@/lib/triage/card-view";
import { Badge, GroupDetail, Vote, type Actions } from "./GroupDetail";
import { GroupDialog } from "./GroupDialog";
import { count, groupSummary, inboxModel, received, urgency, type Item, type Review } from "./model";
import { groupOrigin, groupUrl, inboxUrl, readView, reportUrl, type InboxView } from "./navigation";
import "./inbox.css";

type Props = { initial: StaffData; now: number };

export function InboxList(props: Props) {
  const query = useSearchParams();
  return <Inbox key={query.get("group") ?? query.get("archived") ?? "active"} {...props} />;
}

function Inbox({ initial, now }: Props) {
  const router = useRouter();
  const query = useSearchParams();
  const [view, setView] = useState(() => readView(query));
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const { archived, groupsOnly, search, filter, sort, folded } = view;
  const { live, groups, members, queues, filters, rows, suggestions, matches } = inboxModel(initial, view);
  const groupId = query.get("group");
  const [review, setReview] = useState<Review[] | null>(() => {
    const id = query.get("review");
    if (!id || archived || groupId) return null;
    const suggestion = suggestions.find((r) => r.id === id);
    if (suggestion) return [suggestion];
    const candidates = matches.filter((r) => r.destination?.id === id);
    return candidates.length ? [{ kind: "existing", title: "", candidates }] : null;
  });
  const visible = rows.filter(({ item }) => selected.includes(item.key));
  const selectedReports = visible.flatMap(({ reports }) => reports);
  const canGroup = !archived && visible.length > 1 && selectedReports.every((r) => !r.groupId);
  const filtered = filter !== "All reports" || groupsOnly || search;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const moved = params.get("moved");
    if (moved) {
      if (moved === "archive" || moved === "restore")
        setNotice(moved === "archive" ? "Moved to Archived reports." : "Restored to Inbox and Kanban.");
      params.delete("moved");
      window.history.replaceState(null, "", window.location.pathname + (params.size ? "?" + params : ""));
    }
    const top = Number(params.get("scroll"));
    if (top > 0) document.querySelector("main.staff-inbox")?.scrollTo(0, top);
    // A review deep-link is consumed once. Going back after inspection
    // should show the filtered table, with no approval dialog open.
    if (params.has("review")) {
      const id = params.get("review");
      params.delete("review");
      const next = readView(params);
      if (review && id) next.filter = review[0]?.kind === "existing" ? "Existing work" : "Suggested group";
      else setNotice("This suggestion is no longer available.");
      setView(next);
      window.history.replaceState(null, "", inboxUrl(next));
    }
    // The user may navigate back to a cached page after acknowledging a report.
    function returned(event: PageTransitionEvent) {
      if (event.persisted) router.refresh();
    }
    window.addEventListener("pageshow", returned);
    return () => window.removeEventListener("pageshow", returned);
  }, [router]);

  // Link navigation (including the sidebar's Inbox link) may reuse the
  // mounted list. Keep the controls in sync with the new history entry.
  useEffect(() => {
    if (query.toString() !== new URLSearchParams(window.location.search).toString()) return;
    const incoming = readView(query);
    setView((current) => (inboxUrl(incoming) === inboxUrl(current) ? current : incoming));
    if (!query.size) setSelected([]);
  }, [query]);

  useEffect(() => {
    if (review || busy || groupId) return;
    function refresh() {
      if (document.visibilityState === "visible") router.refresh();
    }
    const timer = setInterval(refresh, initial.review.waitingJobs ? 3000 : 6000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [initial.review.waitingJobs, review, busy, groupId, router]);

  const actions: Actions = {
    busy,
    save(action, onSaved) {
      if (busy) return;
      setError("");
      setNotice("");
      start(async () => {
        try {
          await staffAction(action);
          onSaved?.();
          router.refresh();
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not save this change. Try again.");
        }
      });
    },
  };

  function update(changes: Partial<InboxView>) {
    const next = { ...view, ...changes };
    setView(next);
    setError("");
    setNotice("");
    if ("search" in changes || "filter" in changes || "groupsOnly" in changes) setSelected([]);
    window.history.replaceState(null, "", inboxUrl(next));
  }

  function reset(changes: Partial<InboxView> = {}) {
    update({ filter: "All reports", groupsOnly: false, search: "", ...changes });
  }

  function open(item: Item) {
    // Real navigation keeps the detail request out of prefetch. Reading a
    // report acknowledges it. Inspecting a proposal or group must never do so.
    const scroll = document.querySelector("main.staff-inbox")?.scrollTop ?? 0;
    const current = new URLSearchParams(window.location.search);
    if (scroll) current.set("scroll", String(Math.round(scroll)));
    else current.delete("scroll");
    const back = groupId ? `/inbox?${current}` : inboxUrl(view, scroll);
    setReview(null);
    setSelected([]);
    window.location.assign(
      "references" in item ? groupUrl(item.id, back, archived) : reportUrl(item.reference, back)
    );
  }

  function showQueue(value: string) {
    reset({ filter: value });
    if (value === "Suggested group" && suggestions.length) setReview(suggestions);
    if (value === "Existing work" && matches.length) {
      setReview([{ kind: "existing", title: "", candidates: matches }]);
    }
  }

  function archive() {
    actions.save(
      {
        type: "archive",
        archived: !archived,
        references: selectedReports.map((r) => r.reference),
      },
      () => {
        setSelected([]);
        setNotice(archived ? "Restored to Inbox and Kanban." : "Moved to Archived reports.");
      }
    );
  }

  const message = (error || notice) && (
    <div className="notice bar between short" role={error ? "alert" : "status"}>
      {error || notice}
      <button
        className="plain"
        onClick={() => {
          setError("");
          setNotice("");
        }}
      >
        Dismiss
      </button>
    </div>
  );

  if (groupId) {
    const group = groups.get(groupId);
    const origin = groupOrigin(query, group?.archived ?? archived);
    return (
      <div className="under inbox-detail">
        {message}
        {group ? (
          <GroupDetail
            group={group}
            reports={members(group)}
            origin={origin}
            actions={actions}
            openReport={open}
            notify={setNotice}
          />
        ) : (
          <div className="notice bar between">
            This group is no longer available. <a href={origin.href}>Back to {origin.label}</a>
          </div>
        )}
      </div>
    );
  }

  const reviewable =
    !archived &&
    ((filter === "Suggested group" && suggestions.length > 0) ||
      (filter === "Existing work" && matches.length > 0));

  return (
    <>
      <div className="under inbox-table">
        {!review && message}
        <div className="bar between intro">
          <div className="bar">
            <h1>{archived ? "Archived reports" : "Inbox"}</h1>
            <span className="muted short">
              {archived ? count(rows.length, "item") : count(live.length, "report")}
            </span>
          </div>
          {!archived && (
            <button
              className={groupsOnly ? "sel" : ""}
              aria-pressed={groupsOnly}
              onClick={() => reset({ groupsOnly: !groupsOnly })}
            >
              <Icon name="group" /> Groups only
            </button>
          )}
        </div>
        {!archived && (
          <div className="attention">
            <div className="bar between">
              <h3>
                <Icon name="inbox" /> Needs attention
              </h3>
              {initial.review.waitingJobs > 0 && <small role="status">Checking for related reports…</small>}
              <button
                className="plain muted short"
                aria-expanded={!folded}
                onClick={() => update({ folded: !folded })}
              >
                {folded ? "Show" : "Hide"}
              </button>
            </div>
            {!folded && (
              <section>
                {queues.map((q) => (
                  <button
                    key={q.filter}
                    disabled={!q.reports.length}
                    className={filter === q.filter ? "sel" : ""}
                    aria-pressed={filter === q.filter}
                    onClick={() => showQueue(q.filter)}
                  >
                    <Icon name={q.icon} />
                    <b>{q.reports.length}</b>
                    {q.label}
                    <Icon name="right" />
                  </button>
                ))}
              </section>
            )}
          </div>
        )}
        <div className="bar tools">
          <label className="search">
            <Icon name="search" />
            <input
              type="search"
              aria-label="Search reports"
              placeholder="Search reports, firms or references"
              value={search}
              onChange={(e) => update({ search: e.target.value })}
            />
          </label>
          {!archived && (
            <select
              aria-label="Filter"
              value={filter}
              onChange={(event) => {
                const value = event.target.value;
                const reportsOnly =
                  queues.some((q) => q.filter === value) || ["Standalone", "Grouped"].includes(value);
                update({ filter: value, groupsOnly: !reportsOnly && groupsOnly });
              }}
            >
              {filters.map((value) => (
                <option key={value}>{value}</option>
              ))}
              {!filters.includes(filter) && <option>{filter}</option>}
            </select>
          )}
          <select aria-label="Sort" value={sort} onChange={(e) => update({ sort: e.target.value })}>
            <option>Newest</option>
            <option>Most votes</option>
            <option>Urgency</option>
          </select>
        </div>
        {visible.length ? (
          <div className="bar notice short">
            <b>{visible.length} selected</b>
            {canGroup && (
              <button
                className="solid"
                onClick={() =>
                  setReview([
                    {
                      kind: "manual",
                      title: "",
                      candidates: selectedReports.map((report) => ({ report, reason: null })),
                    },
                  ])
                }
              >
                Group reports
              </button>
            )}
            <button disabled={busy} onClick={archive}>
              {archived ? "Unarchive" : "Archive"}
            </button>
            <button className="plain" onClick={() => setSelected([])}>
              Cancel
            </button>
          </div>
        ) : filtered ? (
          <div className="bar between notice short">
            <span>
              {rows.length} shown · {groupsOnly ? "Groups" : filter}
            </span>
            {reviewable && (
              <button className="plain" onClick={() => showQueue(filter)}>
                Review suggestions
              </button>
            )}
            <button className="plain" data-a="clearFilter" onClick={() => reset()}>
              Clear filters ×
            </button>
          </div>
        ) : null}
        <div className="rows" data-testid="inbox-list">
          <div className="r head">
            <input
              type="checkbox"
              aria-label="Select all visible"
              disabled={!rows.length}
              checked={!!rows.length && visible.length === rows.length}
              ref={(box) => {
                if (box) box.indeterminate = !!visible.length && visible.length < rows.length;
              }}
              onChange={(e) => setSelected(e.target.checked ? rows.map(({ item }) => item.key) : [])}
            />
            <span>Feedback / firm</span>
            <button
              className="plain"
              onClick={() => update({ sort: sort === "Most votes" ? "Newest" : "Most votes" })}
            >
              Votes{sort === "Most votes" && " ↓"}
            </button>
            <span className="urg">Urgency</span>
            <span className="lin">Linear</span>
            <span className="time">Received</span>
          </div>
          {rows.map(({ item, reports, unread, latest }) => {
            const picked = selected.includes(item.key);
            const group = "references" in item;
            const parent = !group && item.groupId && groups.get(item.groupId);
            return (
              <div
                key={item.key}
                data-open={item.key}
                data-testid={group ? "inbox-group" : "inbox-report"}
                className={`r${unread ? " unread" : ""}${picked ? " picked" : ""}`}
                onClick={(e) => {
                  if (!(e.target as Element).closest("input,button,a")) open(item);
                }}
              >
                <input
                  type="checkbox"
                  aria-label={`Select ${item.title}`}
                  checked={picked}
                  onChange={() =>
                    setSelected(picked ? selected.filter((key) => key !== item.key) : [...selected, item.key])
                  }
                />
                <div>
                  <button className="subject" onClick={() => open(item)}>
                    {group && (
                      <>
                        <Icon name="group" />{" "}
                      </>
                    )}
                    {item.title}
                  </button>
                  <small>
                    {group ? (
                      groupSummary(reports)
                    ) : (
                      <>
                        {firmLabel(item.firmName)} ·{" "}
                        <span data-testid="inbox-report-reference">{item.reference}</span>
                        {parent && ` · ${parent.title}`}
                      </>
                    )}
                  </small>
                </div>
                <Vote item={item} actions={actions} />
                <div className="urg">
                  {urgency(item) ? <Badge item={item} /> : <span className="muted">—</span>}
                </div>
                <span className="lin" title={item.linear?.stateName ?? undefined}>
                  {item.linear?.identifier || "—"}
                </span>
                <time className="time muted" dateTime={latest} title={latest}>
                  {received(latest, now)}
                </time>
              </div>
            );
          })}
          {!rows.length && (
            <div className="empty">
              {filtered ? "No matching reports" : archived ? "No archived reports" : "No reports yet."}
            </div>
          )}
        </div>
        <div className="bar between foot">
          <span>
            {count(rows.length, "row")} ·{" "}
            {count(
              rows.reduce((n, r) => n + r.reports.length, 0),
              "report"
            )}
          </span>
          <span>● Unread</span>
        </div>
      </div>
      {review && (
        <GroupDialog
          reviews={review}
          actions={actions}
          now={now}
          error={error}
          openReport={open}
          close={() => {
            setReview(null);
            setError("");
          }}
          approved={(n) => {
            setReview(null);
            reset({ groupsOnly: true });
            setNotice(`${count(n, "report")} grouped and acknowledged.`);
          }}
        />
      )}
    </>
  );
}
