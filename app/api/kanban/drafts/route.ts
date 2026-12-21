import { kanbanRoutes } from "@/lib/kanban/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Drops every draft placement. Product owner only. */
export const DELETE = kanbanRoutes.discardDrafts;
