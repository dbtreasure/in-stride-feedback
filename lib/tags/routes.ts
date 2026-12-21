// Server only. The tagging routes as the app serves them.
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { createTaggingHandlers } from "./handler";

export const taggingRoutes = createTaggingHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
  startDueJobs: () => startDueJobs(),
});
