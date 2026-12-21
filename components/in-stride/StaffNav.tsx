"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** The two In Stride workspace destinations (design decisions: navigation). */
const DESTINATIONS = [
  { href: "/inbox", label: "Inbox" },
  { href: "/kanban", label: "Kanban" },
] as const;

/**
 * Staff navigation between the Inbox and the Kanban. It only links: every
 * page and route behind it checks the role itself.
 */
export function StaffNav() {
  const pathname = usePathname();
  return (
    <nav className="workspace-nav" aria-label="In Stride">
      {DESTINATIONS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
