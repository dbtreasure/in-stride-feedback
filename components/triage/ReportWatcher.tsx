"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { onOwnChange } from "@/lib/inbox/own-change";

/** How often an open report asks whether it has changed. */
const LOOK_MS = 3000;

/**
 * Keeps an open report current without a reload. Now and then it asks the
 * server for the report's change token; when that differs from the token the
 * screen was rendered with, the server-rendered parts (the card, the list
 * row) are fetched again in place. Nothing is navigated, focused or
 * scrolled, and what a staff member is typing lives in the sections' own
 * state, so it stays.
 *
 * A change that came from elsewhere, such as the attorney adding a comment,
 * is also said in a quiet line, so the reader knows the report moved.
 */
export function ReportWatcher({
  reference,
  token,
}: {
  reference: string;
  /** The change token the screen was rendered with. */
  token: string;
}) {
  const router = useRouter();
  const rendered = useRef(token);
  // Tokens already acted on: the viewer's own changes, and changes already fetched.
  const known = useRef(new Set<string>());
  const settlingOwnChange = useRef(false);
  const [changedAt, setChangedAt] = useState<string | null>(null);

  useEffect(() => {
    rendered.current = token;
  }, [token]);

  useEffect(() => {
    async function look(): Promise<string | null> {
      try {
        const response = await fetch(`/api/inbox/reports/${reference}/changes`, { cache: "no-store" });
        if (!response.ok) return null;
        return ((await response.json()) as { token: string }).token;
      } catch {
        // A missed look is not worth a message; the next one follows.
        return null;
      }
    }

    // The viewer's own change: catch the rest of the screen up at once, and
    // remember its token so it is not then reported as someone else's.
    const stopListening = onOwnChange(async () => {
      settlingOwnChange.current = true;
      router.refresh();
      const own = await look();
      if (own) known.current.add(own);
      settlingOwnChange.current = false;
    });

    const timer = setInterval(async () => {
      if (document.visibilityState !== "visible" || settlingOwnChange.current) return;
      const latest = await look();
      if (!latest || settlingOwnChange.current) return;
      if (latest === rendered.current || known.current.has(latest)) return;
      known.current.add(latest);
      setChangedAt(new Date().toISOString().slice(11, 16));
      router.refresh();
    }, LOOK_MS);

    return () => {
      stopListening();
      clearInterval(timer);
    };
  }, [reference, router]);

  return (
    <p className="triage-updated" role="status" data-testid="triage-card-updated">
      {changedAt && `Updated while open · ${changedAt} UTC`}
    </p>
  );
}
