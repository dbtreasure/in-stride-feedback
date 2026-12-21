import { kanbanRoutes } from "@/lib/kanban/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Places one work item. Product owner only. */
export const POST = kanbanRoutes.place;
