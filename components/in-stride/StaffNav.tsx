"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { Persona } from "@/lib/access/persona";
import type { PersonaRole } from "@/lib/db/schema";
import { Icon } from "./Icon";

const sections = [
  ["/inbox", "Inbox", "inbox"],
  ["/kanban", "Kanban", "board"],
  ["/inbox?archived=1", "Archived reports", "archive"],
] as const;

export function StaffNav({
  role,
  unread,
  children,
  personas,
}: {
  personas: (Persona & { label: string })[];
  role: PersonaRole;
  unread?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const params = useSearchParams();
  const back = params.get("back") ?? "";
  const current =
    path.startsWith("/kanban") || back.startsWith("/kanban")
      ? 1
      : params.get("archived") === "1" || back.includes("archived=1")
      ? 2
      : 0;
  const persona = personas.find((p) => p.role === role)!;
  const logo = (
    <div className="logo">
      <i aria-hidden="true" />
      In Stride
    </div>
  );
  return (
    <>
      <div className="mini bar between">
        {logo}
        <button
          className="plain"
          aria-expanded={open}
          aria-controls="staff-menu"
          onClick={() => setOpen(!open)}
        >
          <Icon name="menu" /> Menu
        </button>
      </div>
      <div className="shell">
        <aside id="staff-menu" className={open ? "open" : ""}>
          {logo}
          <nav aria-label="In Stride">
            {sections.map(([href, title, icon], i) => (
              <Link
                className={i === current ? "sel" : ""}
                key={href}
                href={href}
                aria-current={current === i ? "page" : undefined}
                prefetch={false}
                onClick={() => setOpen(false)}
              >
                <Icon name={icon} />
                {title}
                {i === 0 && unread !== undefined && (
                  <span className="count" aria-label={unread + " unread"}>
                    {unread}
                  </span>
                )}
              </Link>
            ))}
          </nav>
          <form className="who" action="/api/persona" method="post">
            <small>{persona.name}</small>
            <select
              name="persona"
              aria-label="Demo persona"
              value={persona.id}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
            >
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </form>
        </aside>
        <main className={path.startsWith("/kanban") ? "staff-board" : "staff-inbox"}>{children}</main>
      </div>
    </>
  );
}
