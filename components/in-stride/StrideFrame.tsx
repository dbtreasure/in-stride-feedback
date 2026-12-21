import type { ReactNode } from "react";
import type { PersonaRole } from "@/lib/db/schema";
import { StaffNav } from "./StaffNav";

const WORKSPACE: Partial<Record<PersonaRole, string>> = {
  triager: "Triage",
  product_owner: "Product review",
};

/**
 * The In Stride workspace frame staff see on every In Stride screen: the
 * product, their workspace, the two destinations, and the screen itself. It
 * only frames: the page inside has already checked the role.
 */
export function StrideFrame({ role, children }: { role: PersonaRole; children: ReactNode }) {
  return (
    <div className="stride-context">
      <header>
        <span className="logo" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="brand">In Stride</span>
        <span className="dim" aria-hidden="true">
          /
        </span>{" "}
        <span className="workspace">{WORKSPACE[role]}</span> <StaffNav role={role} />
      </header>
      {children}
    </div>
  );
}
