import type { LinearLink } from "@/lib/kanban/view";

/**
 * A linked Linear issue's identifier, as a direct link that opens the issue
 * in Linear. Shown only for an issue Linear returned.
 */
export function LinearMark({
  link,
  full = false,
}: {
  link: Pick<LinearLink, "identifier" | "url">;
  /** "Open in Linear · CORE-141" rather than the identifier alone. */
  full?: boolean;
}) {
  return (
    <a
      className="kb-jump"
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="linear-mark"
      aria-label={`Open ${link.identifier} in Linear`}
    >
      <i className="kb-linear" aria-hidden="true" />
      {full ? "Open in Linear · " : ""}
      {link.identifier} ↗
    </a>
  );
}
