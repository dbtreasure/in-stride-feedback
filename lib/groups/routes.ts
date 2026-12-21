// Server only. The feedback group routes as the app serves them.
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { createGroupHandlers } from "./handler";

export const groupRoutes = createGroupHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
  startDueJobs: () => startDueJobs(),
});
