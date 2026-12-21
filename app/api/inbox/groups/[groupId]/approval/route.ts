import { groupRoutes } from "@/lib/groups/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Retired. Approvals go through /api/staff. */
export const POST = groupRoutes.approve;
