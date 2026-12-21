import { redirect } from "next/navigation";
import { Refused } from "@/components/in-stride/Refused";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";

/** Keep bookmarked group review links working through the staff-only Inbox. */
export default async function GroupReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ report?: string | string[] }>;
}) {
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
  const { report } = await searchParams;
  if (typeof report === "string" && REFERENCE_PATTERN.test(report)) {
    redirect(`/inbox/${report}?back=${encodeURIComponent("/inbox?groups=1")}`);
  }
  redirect("/inbox?groups=1");
}
