import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { createChangesHandlers } from "@/lib/inbox/changes-handler";
import { startDueJobs } from "@/lib/jobs/app";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether an open triage card's report has changed: an opaque token, for staff only. */
export const { GET } = createChangesHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
  startDueJobs: () => startDueJobs(),
});
