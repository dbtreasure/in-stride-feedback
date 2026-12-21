import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { ReportPane } from "@/components/triage/ReportPane";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Report — In Stride (demo)" };

export default async function TriageCardPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ back?: string | string[] }>;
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

  const [{ reference }, { back }] = await Promise.all([params, searchParams]);
  const role = visitor.persona.role;
  return (
    <StrideFrame role={role}>
      <ReportPane reference={reference} role={role} back={typeof back === "string" ? back : null} />
    </StrideFrame>
  );
}
