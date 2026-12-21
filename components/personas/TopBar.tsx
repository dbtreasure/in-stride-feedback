import {
  PERSONAS,
  ROLE_LABEL,
  type Persona,
} from "@/lib/access/persona";

const PRODUCT: Record<Persona["role"], string> = {
  attorney: "Esquire",
  triager: "In Stride",
  product_owner: "In Stride",
};

/**
 * The demo persona switcher, above whichever product is showing. It belongs
 * to the demo; In Stride's own navigation is in its workspace frame. Each
 * persona is a plain form button, so switching works before any script
 * loads; the server sets the cookie and redirects.
 */
export function TopBar({ persona }: { persona: Persona | null }) {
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
    </header>
  );
}
