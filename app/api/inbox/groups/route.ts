import { groupRoutes } from "@/lib/groups/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The group review, for staff. */
export const GET = groupRoutes.getReview;
