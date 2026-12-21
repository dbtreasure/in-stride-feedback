import { taggingRoutes } from "@/lib/tags/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A staff member adds a tag by hand, or removes one. Body: `{ tagId }`; to
 * add, `{ label }` instead adds the tag with that label, making it if new.
 */
export const POST = taggingRoutes.addTag;
export const DELETE = taggingRoutes.removeTag;
