import { kanbanRoutes } from "@/lib/kanban/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The board's work items, as the visitor's role sees them. Staff only. */
export const GET = kanbanRoutes.getBoard;
