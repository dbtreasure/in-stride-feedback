// Server components only.
import { cache } from "react";
import { getDb } from "@/lib/db/client";
import { listInboxRows, type InboxRow } from "./rows";

/**
 * The Inbox list for this request, or null when it could not be loaded. The
 * Inbox layout and the page beside it both ask; the database is asked once.
 * The caller has already checked the role.
 */
export const loadInboxRows = cache(async (): Promise<InboxRow[] | null> => {
  try {
    return await listInboxRows(getDb());
  } catch (error) {
    console.error("[inbox] could not list reports", error);
    return null;
  }
});
