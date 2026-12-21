import type { ReactNode } from "react";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { InboxList } from "@/components/inbox/InboxList";
import { InboxView } from "@/components/inbox/InboxView";
import { STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { getDb } from "@/lib/db/client";
import { getGroupReview } from "@/lib/groups/store";
import { loadInboxRows } from "@/lib/inbox/server";

/** How many proposed feedback groups wait for a staff member. Zero when that cannot be read. */
async function countProposedGroups(): Promise<number> {
  try {
    const review = await getGroupReview(getDb());
    return review.groups.filter((group) => group.status === "proposed").length;
  } catch (error) {
    console.error("[inbox] could not count the proposed groups", error);
    return 0;
  }
}

/**
 * The Inbox workspace: the list of reports stays on the left while the
 * selected report shows beside it, at /inbox and at /inbox/[reference] alike.
 *
 * The list is loaded here only for staff. Anyone else gets the page alone,
 * which turns them away itself; this layout is not what keeps them out.
 */
export default async function InboxLayout({ children }: { children: ReactNode }) {
  const visitor = await currentVisitor();
  if (!hasRole(visitor, STAFF_ROLES)) return children;

  const [rows, proposedGroups] = await Promise.all([loadInboxRows(), countProposedGroups()]);
  return (
    <StrideFrame role={visitor.persona.role}>
      <div className="layout">
        <InboxView rows={rows}>
          <InboxList rows={rows} proposedGroups={proposedGroups} role={visitor.persona.role} />
          {children}
        </InboxView>
      </div>
    </StrideFrame>
  );
}
