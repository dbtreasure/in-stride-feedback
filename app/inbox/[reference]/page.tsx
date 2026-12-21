import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { ReportPane } from "@/components/triage/ReportPane";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Report — In Stride (demo)" };

export default async function TriageCardPage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  const visitor = await currentVisitor();
  // The access gate comes first; its form lives on the front page.
  if (visitor.access !== "granted") redirect("/");

  // The role is settled before the report is looked up, so an attorney learns
  // nothing about it, not even whether it exists.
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

  const { reference } = await params;
  return (
    <ReportPane
      reference={reference}
      viewer={{ personaId: visitor.persona.id, role: visitor.persona.role }}
    />
  );
}
