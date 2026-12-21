"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { forgetReport } from "@/components/inbox/InboxView";
import { reportInPath } from "@/lib/inbox/last-report";
import type { PersonaRole } from "@/lib/db/schema";

/** The two In Stride workspace destinations (design decisions: navigation). */
const DESTINATIONS = [
  { href: "/inbox", label: "Inbox" },
  { href: "/kanban", label: "Kanban" },
] as const;

/**
 * Staff navigation between the Inbox and the Kanban. It only links: every
 * page and route behind it checks the role itself.
 */
export function StaffNav({ role }: { role: PersonaRole }) {
  const pathname = usePathname();
  return (
    <nav className="workspace-nav" aria-label="In Stride">
      {DESTINATIONS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
          // The Inbox answers with the report to open, which is decided when it is asked for.
          prefetch={href === "/inbox" ? false : undefined}
          onClick={() => {
            // "Inbox" chosen on a report asks for the Inbox itself, newest first.
            if (href === "/inbox" && reportInPath(pathname)) forgetReport(role);
          }}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
