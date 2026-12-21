import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { Board } from "@/components/kanban/Board";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { viewerFor } from "@/lib/kanban/handler";
import { listWorkItems } from "@/lib/kanban/store";
import { isBoardSort, type BoardViewer, type WorkItem } from "@/lib/kanban/view";
import { refreshLinearStatusSafely } from "@/lib/linear/handoff";
import { getLinear } from "@/lib/linear/providers";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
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
  const search = await searchParams;
  // A report is read in the Inbox: an old board link to one still lands on it.
  const reference = one(search.report);
  if (REFERENCE_PATTERN.test(reference)) redirect(`/inbox/${reference}`);
  const items = await loadItems(viewer);
  const groups = (items ?? []).flatMap((item) =>
    item.groupId === null ? [] : [{ id: item.groupId, title: item.title }],
  );
  // An unknown or unapproved group filters nothing: the whole board is shown.
  const group =
    groups.find((candidate) => candidate.id === one(search.group))?.id ?? null;
  const query = one(search.q).slice(0, 100).trim();
  const sort = one(search.sort);

  return (
    <StrideFrame role={visitor.persona.role}>
      <div className="kb-page">
        <div className="kb" aria-label="In Stride Kanban" data-testid="kanban">
          {items === null ? (
            <div className="kb-failed" role="alert">
              The board could not be loaded right now. Reload to try again.
            </div>
          ) : (
            <Board
              items={items}
              groups={groups}
              group={group}
              initialQuery={query}
              initialSort={isBoardSort(sort) ? sort : "newest"}
            />
          )}
        </div>
      </div>
    </StrideFrame>
  );
}
