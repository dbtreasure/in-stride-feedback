import type { PersonaRole } from "@/lib/db/schema";
import { StaffNav } from "./StaffNav";

const WORKSPACE: Partial<Record<PersonaRole, string>> = {
  triager: "Triage",
  product_owner: "Product review",
};

/** The In Stride bar staff see on every screen: the product, their workspace and its navigation. */
export function StrideHeader({ role }: { role: PersonaRole }) {
  return (
    <div className="stride stride-head">
      <span className="stride-logo" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="stride-brand">In Stride</span>
      <span className="dim" aria-hidden="true">
        /
      </span>
      <span>{WORKSPACE[role]}</span>
      <StaffNav />
    </div>
  );
}
