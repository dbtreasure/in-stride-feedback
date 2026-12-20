import Link from "next/link";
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
 * The fixed top bar: the persona switcher and, for staff, the two In Stride
 * destinations. Each persona is a plain form button, so switching works
 * before any script loads; the server sets the cookie and redirects.
 */
export function TopBar({ persona }: { persona: Persona | null }) {
  const staff = persona !== null && STAFF_ROLES.includes(persona.role);
  return (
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
      {staff && (
        <nav className="topbar-nav" aria-label="In Stride">
          <Link href="/inbox">Inbox</Link>
          <Link href="/kanban">Kanban</Link>
        </nav>
      )}
    </header>
  );
}
