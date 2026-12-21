import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EmailSection } from "@/components/inbound/EmailSection";
import { Refused } from "@/components/in-stride/Refused";
import { Board } from "@/components/kanban/Board";
import { Destination, OriginalPicker, ReportDialog } from "@/components/kanban/ReportDialog";
import { InternalSection } from "@/components/triage/InternalSection";
import { ReceiptSection } from "@/components/triage/ReceiptSection";
import { TaggingSection } from "@/components/triage/TaggingSection";
import { TriageCard } from "@/components/triage/TriageCard";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { viewerFor } from "@/lib/kanban/handler";
import { getBoardReport, listWorkItems, type BoardReport } from "@/lib/kanban/store";
import { LANE_LABEL, type BoardViewer, type WorkItem } from "@/lib/kanban/view";
import { getCardReceipt } from "@/lib/receipts/store";
import type { CardReceipt } from "@/lib/receipts/view";
import { getCardTagging } from "@/lib/tags/store";
import type { CardTagging } from "@/lib/tags/view";
import "../inbox/triage.css";
import "../inbox/internal.css";
import "./kanban.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kanban — In Stride (demo)" };

type Search = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

async function loadItems(viewer: BoardViewer): Promise<WorkItem[] | null> {
  try {
    return await listWorkItems(getDb(), viewer);
  } catch (error) {
    console.error("[kanban] could not load the board", error);
    return null;
  }
}

type OpenReport = BoardReport & { tagging: CardTagging | null; receipt: CardReceipt | null };

/** The report to open over the board, or null when it belongs to no work item. */
async function loadReport(viewer: BoardViewer, reference: string): Promise<OpenReport | null> {
  try {
    const db = getDb();
    const found = await getBoardReport(db, viewer, reference);
    if (!found) return null;
    const [tagging, receipt] = await Promise.all([
      // The report stays readable even if its tags or receipt cannot be loaded.
      getCardTagging(db, reference).catch((error: unknown) => {
        console.error("[kanban] could not load the report's tags", error);
        return null;
      }),
      getCardReceipt(db, reference).catch((error: unknown) => {
        console.error("[kanban] could not load the report's receipt", error);
        return null;
      }),
    ]);
    return { ...found, tagging, receipt };
  } catch (error) {
    console.error("[kanban] could not load the report", error);
    return null;
  }
}

function boardHref(group: string | null, query: string, report: string | null): string {
  const params = new URLSearchParams();
  if (group) params.set("group", group);
  if (query) params.set("q", query);
  if (report) params.set("report", report);
  const search = params.toString();
  return search ? `/kanban?${search}` : "/kanban";
}

export default async function KanbanPage({ searchParams }: { searchParams: Promise<Search> }) {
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
          <Refused acting={visitor.persona ? ROLE_LABEL[visitor.persona.role].toLowerCase() : null} />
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
  const group = groups.find((candidate) => candidate.id === one(search.group))?.id ?? null;
  const query = one(search.q).slice(0, 100).trim();
  const reference = one(search.report);
  const open = items && reference ? await loadReport(viewer, reference) : null;
  // Opening a report is using In Stride: jobs that are due start after the response.
  if (open) startDueJobs();

  return (
    <div className="kb-page">
      <div className="kb" aria-label="In Stride Kanban" data-testid="kanban">
        <header className="kb-header">
          <span className="kb-logo" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <b>In Stride</b>
          <small>/</small>
          <span>{owner ? "Product review" : "Triage"}</span>
          <h1 className="visually-hidden">Kanban</h1>
          <nav className="kb-nav" aria-label="Workspace">
            <Link href="/inbox">Inbox</Link>
            <Link href="/kanban" aria-current="page">
              Kanban
            </Link>
          </nav>
        </header>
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
                title={open.item.kind === "group" ? open.item.title : "Triage report"}
                reference={open.card.reference}
              >
                <div className="kb-stickybar">
                  {owner && !open.item.locked ? (
                    <Destination key={open.item.key} itemKey={open.item.key} lane={open.item.lane} />
                  ) : (
                    <small data-testid="report-dialog-lane">
                      {LANE_LABEL[open.item.lane]}
                      {open.item.locked && " · Follows delivery status"}
                    </small>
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
                  <TriageCard key={open.card.reference} card={open.card}>
                    <EmailSection card={open.card} />
                    {open.tagging ? (
                      <TaggingSection reference={open.card.reference} initial={open.tagging} />
                    ) : (
                      <p className="kb-dim" role="alert">
                        The tags could not be loaded right now. Reload to try again.
                      </p>
                    )}
                    <InternalSection
                      reference={open.card.reference}
                      initial={open.card.internal}
                      viewer={{ personaId: visitor.persona.id, role: visitor.persona.role }}
                    />
                    <ReceiptSection receipt={open.receipt} />
                  </TriageCard>
                </div>
              </ReportDialog>
            )}
          </Board>
        )}
      </div>
    </div>
  );
}
