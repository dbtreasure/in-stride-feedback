import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { ReportPane } from "@/components/triage/ReportPane";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { loadInboxRows } from "@/lib/inbox/server";
import { startDueJobs } from "@/lib/jobs/app";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inbox — In Stride (demo)" };

/** The Inbox: the list (from the layout) with the newest report open beside it. */
export default async function InboxPage() {
  const visitor = await currentVisitor();
  // The access gate comes first; its form lives on the front page.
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

  const rows = await loadInboxRows();
  const newest = rows?.[0];
  if (newest) {
    return (
      <ReportPane
        reference={newest.reference}
        viewer={{ personaId: visitor.persona.id, role: visitor.persona.role }}
      />
    );
  }
  // Using the Inbox is what moves waiting background jobs along (docs/adr/0002).
  startDueJobs();
  return (
    <main className="stride-detail">
      {rows === null ? (
        <div className="notice notice-error" role="alert">
          <p>Reports could not be loaded right now. Reload to try again.</p>
        </div>
      ) : (
        <p className="dim">No reports yet.</p>
      )}
    </main>
  );
}
