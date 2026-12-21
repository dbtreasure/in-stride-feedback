// Server only, inside a request: starts background jobs once the response
// has been sent (docs/adr/0002). `after` keeps the work off the response and
// is best-effort; a job it does not finish is picked up the next time the
// Inbox is used, or taken over once its attempt goes stale.
import { after } from "next/server";
import { getDb } from "@/lib/db/client";
import { appJobHandlers } from "./registry";
import { runDueJobs } from "./runner";

/**
 * Starts the jobs that are due after this request's response. With a report,
 * only that report's jobs: the ones a new report has just written.
 */
export function startDueJobs(reportId?: string): void {
  after(async () => {
    try {
      await runDueJobs(getDb(), appJobHandlers(process.env), { reportId });
    } catch (error) {
      console.error("[jobs] could not run due jobs", error);
    }
  });
}
