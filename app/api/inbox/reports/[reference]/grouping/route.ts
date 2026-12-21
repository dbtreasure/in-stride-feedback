import { groupRoutes } from "@/lib/groups/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One report's grouping, and placing it by hand. */
export const GET = groupRoutes.getGrouping;
export const POST = groupRoutes.place;
