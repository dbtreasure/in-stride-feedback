import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { GroupReview } from "@/components/groups/GroupReview";
import { ReportPane } from "@/components/triage/ReportPane";
import { Refused } from "@/components/in-stride/Refused";
import { ROLE_LABEL, STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { getGroupReview } from "@/lib/groups/store";
import type { GroupReview as GroupReviewData } from "@/lib/groups/view";
import { startDueJobs } from "@/lib/jobs/app";
import "./groups.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Feedback groups — In Stride (demo)" };

const REFERENCE_PATTERN = /^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/;

async function loadReview(): Promise<GroupReviewData | null> {
  try {
    return await getGroupReview(getDb());
  } catch (error) {
    console.error("[groups] could not load the group review", error);
    return null;
  }
}

/**
 * The group review: every feedback group, proposed or approved, with each
 * original report beneath it. Staff only; the role is settled before any
 * report is read.
 */
export default async function GroupReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ report?: string | string[] }>;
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

  const asked = (await searchParams).report;
  const candidate = Array.isArray(asked) ? asked[0] : asked;
  // Only a well-formed reference is looked up; anything else opens nothing.
  const reference = candidate && REFERENCE_PATTERN.test(candidate) ? candidate : null;
  const review = await loadReview();
  // Using the Inbox is what moves waiting background jobs along (docs/adr/0002).
  startDueJobs();
  // The Inbox layout supplies the In Stride frame and the list beside this.
  return (
    <main className="group-review-page">
      {review === null ? (
        <div className="notice-box" role="alert">
          Feedback groups could not be loaded right now. Reload to try again.
        </div>
      ) : (
        <GroupReview initial={review} opened={reference}>
          {reference && (
            <ReportPane
              as="div"
              reference={reference}
              viewer={{ personaId: visitor.persona.id, role: visitor.persona.role }}
            />
          )}
        </GroupReview>
      )}
    </main>
  );
}
