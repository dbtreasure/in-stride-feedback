import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { lastReportCookie, reportToOpen } from "@/lib/inbox/last-report";
import { loadInboxRows } from "@/lib/inbox/server";
import { startDueJobs } from "@/lib/jobs/app";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inbox — In Stride (demo)" };

/**
 * The Inbox asked for without naming a report: it goes on to a report's own
 * address, so the report beside the list is always the same page whichever
 * way it was reached, and choosing its row again loads nothing anew.
 */
export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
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
  // A report is always shown at its own address: the one this role last had
  // open in this browser, else the newest.
  const remembered = (await cookies()).get(lastReportCookie(visitor.persona.role))?.value;
  const open = reportToOpen(remembered, (rows ?? []).map((row) => row.reference));
  if (open) {
    // Whatever was asked with the Inbox is asked of the report's address too.
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(await searchParams)) {
      for (const one of Array.isArray(value) ? value : [value ?? ""]) query.append(name, one);
    }
    const asked = query.toString();
    redirect(`/inbox/${open}${asked ? `?${asked}` : ""}`);
  }
  // Using the Inbox is what moves waiting background jobs along (docs/adr/0002).
  startDueJobs();
  return (
    <main>
      {rows === null ? (
        <div className="notice-box" role="alert">
          Reports could not be loaded right now. Reload to try again.
        </div>
      ) : (
        <p className="dim">No reports yet.</p>
      )}
    </main>
  );
}
