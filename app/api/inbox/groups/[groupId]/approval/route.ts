import { groupRoutes } from "@/lib/groups/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A staff member approves a group. Body: `{ excluded: [reference, ...] }`. */
export const POST = groupRoutes.approve;
