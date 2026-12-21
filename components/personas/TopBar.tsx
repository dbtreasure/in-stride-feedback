import { StrideHeader } from "@/components/in-stride/StrideHeader";
import {
  PERSONAS,
  ROLE_LABEL,
  STAFF_ROLES,
  type Persona,
} from "@/lib/access/persona";

const PRODUCT: Record<Persona["role"], string> = {
  attorney: "Esquire",
  triager: "In Stride",
  product_owner: "In Stride",
};

/**
 * The fixed top bar: the demo persona switcher and, below it for staff, the
 * In Stride bar with its two destinations. The switcher belongs to the demo;
 * the In Stride bar is the product's own navigation. Each persona is a plain
 * form button, so switching works before any script loads; the server sets
 * the cookie and redirects.
 */
export function TopBar({ persona }: { persona: Persona | null }) {
  const staff = persona !== null && STAFF_ROLES.includes(persona.role);
  return (
    <>
    <header className="topbar">
      <form
        className="topbar-personas"
        method="post"
        action="/api/persona"
        role="group"
        aria-label="Demo persona"
      >
        <span className="topbar-label" aria-hidden="true">
          Acting as
        </span>
        {PERSONAS.map((option) => (
          <button
            key={option.id}
            type="submit"
            name="persona"
            value={option.id}
            className="topbar-persona"
            aria-pressed={persona?.id === option.id}
          >
            <span>{ROLE_LABEL[option.role]}</span>
            <small>
              {option.name} · {PRODUCT[option.role]}
            </small>
          </button>
        ))}
      </form>
    </header>
    {staff && <StrideHeader role={persona.role} />}
    </>
  );
}
