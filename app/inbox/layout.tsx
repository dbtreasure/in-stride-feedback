import type { ReactNode } from "react";
import { StrideFrame } from "@/components/in-stride/StrideFrame";
import { InboxList } from "@/components/inbox/InboxList";
import { InboxView } from "@/components/inbox/InboxView";
import { STAFF_ROLES, hasRole } from "@/lib/access/persona";
import { currentVisitor } from "@/lib/access/server";
import { loadInboxRows } from "@/lib/inbox/server";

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

  const rows = await loadInboxRows();
  return (
    <StrideFrame role={visitor.persona.role}>
      <div className="layout">
        <InboxView rows={rows}>
          {/* Group review (ticket 08) is reached from the list's footer, as in the walkthrough. */}
          <InboxList rows={rows} />
          {children}
        </InboxView>
      </div>
    </StrideFrame>
  );
}
