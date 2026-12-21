"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { lastReport } from "@/components/inbox/InboxView";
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
  const router = useRouter();
  return (
    <nav className="workspace-nav" aria-label="In Stride">
      {DESTINATIONS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined}
          onClick={(event) => {
            // Coming back to the Inbox returns to the report last open in this tab.
            // Not from a report or the Inbox itself: there "Inbox" means the Inbox, newest first.
            if (href !== "/inbox") return;
            if (pathname.startsWith("/inbox") && pathname !== "/inbox/groups") return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            const last = lastReport(role);
            if (!last) return;
            event.preventDefault();
            router.push(`/inbox/${last}`);
          }}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
