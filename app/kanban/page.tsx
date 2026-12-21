import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kanban — In Stride (demo)" };

export default async function KanbanPage() {
  const visitor = await currentVisitor();
  if (visitor.access !== "granted") redirect("/");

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

  // The board uses the whole workspace: the Inbox list belongs to the Inbox.
  return (
    <StrideFrame role={visitor.persona.role}>
      <main className="board">
        <h1>Kanban</h1>
        <p className="dim">
          The board is not built yet. Work items will appear here once reports
          can be triaged and grouped.
        </p>
      </main>
    </StrideFrame>
  );
}
