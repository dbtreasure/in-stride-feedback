import { prioritizationRoutes } from "@/lib/prioritization/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Saves the product owner's reviewed changes: a previewed profile's placements and the drafts. Product owner only. */
export const POST = prioritizationRoutes.saveChanges;
