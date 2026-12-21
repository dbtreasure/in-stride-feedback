import { PERSONAS, ROLE_LABEL } from "@/lib/access/persona";
import type { ReactNode } from "react";
import { and, count, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { reports, type PersonaRole } from "@/lib/db/schema";
import { StaffNav } from "./StaffNav";
import "@/app/staff.css";

export async function StrideFrame({ role, children }: { role: PersonaRole; children: ReactNode }) {
  if (role === "attorney") return null;
  const [row] = await getDb()
    .select({ unread: count() })
    .from(reports)
    .where(and(isNull(reports.archivedAt), isNull(reports.acknowledgedAt)))
    .catch(() => []);
  return (
    <div id="stride-review-ui">
      <div className="frame">
        <StaffNav
          personas={PERSONAS.map((p) => ({ ...p, label: ROLE_LABEL[p.role] }))}
          role={role}
          unread={row?.unread}
        >
          {children}
        </StaffNav>
      </div>
    </div>
  );
}
