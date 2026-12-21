import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { Board } from "@/components/kanban/Board";
import { HandoffStart } from "@/components/kanban/HandoffSelection";
import { savedHandoffKeys } from "@/lib/linear/eligibility";
import { LinearMark } from "@/components/kanban/LinearMark";
import {
  Destination,
  OriginalPicker,
  ReportDialog,
} from "@/components/kanban/ReportDialog";
import { ReportPane } from "@/components/triage/ReportPane";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { viewerFor } from "@/lib/kanban/handler";
import {
  getBoardReport,
  listWorkItems,
  type BoardReport,
} from "@/lib/kanban/store";
import { LANE_LABEL, type BoardViewer, type WorkItem } from "@/lib/kanban/view";
import { refreshLinearStatusSafely } from "@/lib/linear/handoff";
import { PRIORITY_LABEL, isLinearPriority } from "@/lib/linear/port";
import { getLinear } from "@/lib/linear/providers";
import "./kanban.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kanban — In Stride (demo)" };

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? "";

async function loadItems(viewer: BoardViewer): Promise<WorkItem[] | null> {
  try {
    // Linked issues' status is read from Linear as the board opens. It never
    // throws and never waits long: with Linear slow, down or not set up the
    // board opens at the last status it knew.
    await refreshLinearStatusSafely(getDb(), () => getLinear(process.env), {
      logError: (message, error) => console.error(message, error),
    });
    return await listWorkItems(getDb(), viewer);
  } catch (error) {
    console.error("[kanban] could not load the board", error);
    return null;
  }
}

/** The report to open over the board, or null when it belongs to no work item. */
async function loadReport(
  viewer: BoardViewer,
  reference: string,
): Promise<BoardReport | null> {
  try {
    return await getBoardReport(getDb(), viewer, reference);
  } catch (error) {
    console.error("[kanban] could not load the report", error);
    return null;
  }
}

function boardHref(
  group: string | null,
  query: string,
  report: string | null,
): string {
  const params = new URLSearchParams();
  if (group) params.set("group", group);
  if (query) params.set("q", query);
  if (report) params.set("report", report);
  const search = params.toString();
  return search ? `/kanban?${search}` : "/kanban";
}

export default async function KanbanPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const visitor = await currentVisitor();
  // The access gate comes first; its form lives on the front page.
  if (visitor.access !== "granted") redirect("/");

  // The role is settled before anything is read, so an attorney learns nothing.
  if (!hasRole(visitor, STAFF_ROLES)) {
    return (
      <div className="page page-wide">
        <header className="masthead">
          <h1>In Stride</h1>
        </header>
        <main>
          <Refused
            acting={
              visitor.persona
                ? ROLE_LABEL[visitor.persona.role].toLowerCase()
                : null
            }
          />
        </main>
      </div>
    );
  }

  const viewer = viewerFor(visitor.persona);
  const owner = viewer === "product_owner";
  const search = await searchParams;
  const items = await loadItems(viewer);
  const groups = (items ?? []).flatMap((item) =>
    item.groupId === null ? [] : [{ id: item.groupId, title: item.title }],
  );
  // An unknown or unapproved group filters nothing: the whole board is shown.
  const group =
    groups.find((candidate) => candidate.id === one(search.group))?.id ?? null;
  const query = one(search.q).slice(0, 100).trim();
  const reference = one(search.report);
  const open = items && reference ? await loadReport(viewer, reference) : null;

  return (
    <StrideFrame role={visitor.persona.role}>
      <div className="kb-page">
        <div className="kb" aria-label="In Stride Kanban" data-testid="kanban">
          <h1 className="visually-hidden">Kanban</h1>
          {items === null ? (
            <div className="kb-failed" role="alert">
              The board could not be loaded right now. Reload to try again.
            </div>
          ) : (
            <Board
              items={items}
              viewer={viewer}
              groups={groups}
              group={group}
              initialQuery={query}
              openReference={open?.card.reference ?? null}
            >
              {open && (
                <ReportDialog
                  closeHref={boardHref(group, query, null)}
                  title={
                    open.item.kind === "group"
                      ? open.item.title
                      : "Triage report"
                  }
                  reference={open.card.reference}
                >
                  <div className="kb-stickybar">
                    {open.item.linear ? (
                      <>
                        <LinearMark link={open.item.linear} full />
                        <small data-testid="report-dialog-lane">
                          {LANE_LABEL[open.item.lane]} ·{" "}
                          {
                            PRIORITY_LABEL[
                              isLinearPriority(open.item.linear.priority)
                                ? open.item.linear.priority
                                : 0
                            ]
                          }
                          {open.item.linear.priority === 0 ? "" : " priority"}
                        </small>
                        {open.item.linear.unapplied && (
                          <p
                            className="kb-notice kb-report-unapplied"
                            data-testid="report-dialog-unapplied"
                          >
                            Created in Linear as “{open.item.linear.title}”.
                            Your later edits were not applied: “
                            {open.item.linear.unapplied.title}” ·{" "}
                            {
                              PRIORITY_LABEL[
                                isLinearPriority(
                                  open.item.linear.unapplied.priority,
                                )
                                  ? open.item.linear.unapplied.priority
                                  : 0
                              ]
                            }
                            . To change the issue, edit it in Linear.
                          </p>
                        )}
                      </>
                    ) : owner && !open.item.locked ? (
                      <Destination
                        key={open.item.key}
                        itemKey={open.item.key}
                        kind={open.item.kind}
                        lane={open.item.lane}
                      />
                    ) : (
                      <small data-testid="report-dialog-lane">
                        {LANE_LABEL[open.item.lane]}
                        {open.item.locked && " · Follows delivery status"}
                      </small>
                    )}
                    {/* Saved in Backlog or To do with no issue yet: create one from here, without
                        moving it. Always in this place, so a handoff under way outlives the item being linked. */}
                    {owner && (
                      <HandoffStart
                        items={[open.item]}
                        keys={savedHandoffKeys([open.item])}
                        label="Create Linear issue…"
                        testId="report-create-issue"
                        back="Back to report"
                      />
                    )}
                  </div>
                  {open.item.reports.length > 1 && (
                    <OriginalPicker
                      current={open.card.reference}
                      originals={open.item.reports.map((report) => ({
                        reference: report.reference,
                        label: `Report ${report.reference} · ${report.firmName ?? "No firm"}`,
                        href: boardHref(group, query, report.reference),
                      }))}
                    />
                  )}
                  <div className="kb-report" aria-label="Original feedback">
                    <ReportPane
                      as="div"
                      reference={open.card.reference}
                      viewer={{
                        personaId: visitor.persona.id,
                        role: visitor.persona.role,
                      }}
                    />
                  </div>
                </ReportDialog>
              )}
            </Board>
          )}
        </div>
      </div>
    </StrideFrame>
  );
}
