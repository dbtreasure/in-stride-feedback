import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kanban — In Stride (demo)" };

export default async function KanbanPage() {
  const visitor = await currentVisitor();
  if (visitor.access !== "granted") redirect("/");

  const staff = hasRole(visitor, STAFF_ROLES);
  return (
    <div className="page page-wide">
      <header className="masthead">
        <h1>{staff ? "Kanban" : "In Stride"}</h1>
        {staff && <p>In Stride · the internal roadmap</p>}
      </header>
      <main>
        {staff ? (
          <p className="empty">
            The board is not built yet. Work items will appear here once
            reports can be triaged and grouped.
          </p>
        ) : (
          <Refused acting={visitor.persona ? ROLE_LABEL[visitor.persona.role].toLowerCase() : null} />
        )}
      </main>
    </div>
  );
}
