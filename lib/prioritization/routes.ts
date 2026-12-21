// Server only. The prioritization route as the app serves it.
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { createPrioritizationHandlers } from "./handler";

export const prioritizationRoutes = createPrioritizationHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});
