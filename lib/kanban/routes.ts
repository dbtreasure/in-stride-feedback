// Server only. The Kanban routes as the app serves them.
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { createKanbanHandlers } from "./handler";

export const kanbanRoutes = createKanbanHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});
