import { taggingRoutes } from "@/lib/tags/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A staff member adds a tag by hand, or removes one. Body: `{ tagId }`. */
export const POST = taggingRoutes.addTag;
export const DELETE = taggingRoutes.removeTag;
