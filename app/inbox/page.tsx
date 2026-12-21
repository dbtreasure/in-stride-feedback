import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { InboxList } from "@/components/inbox/InboxList";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { startDueJobs } from "@/lib/jobs/app";
import { loadStaff } from "@/lib/staff/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Inbox — In Stride (demo)" };

export default async function InboxPage() {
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

  const staff = await loadStaff(visitor.persona.role).catch((error) => {
    console.error("[inbox] could not load staff reports", error);
    return null;
  });
  startDueJobs();
  return (
    <StrideFrame role={visitor.persona.role}>
      {staff ? (
        <InboxList initial={staff} now={Date.now()} />
      ) : (
        <div className="notice" role="alert">
          Reports could not be loaded right now. Reload to try again.
        </div>
      )}
    </StrideFrame>
  );
}
