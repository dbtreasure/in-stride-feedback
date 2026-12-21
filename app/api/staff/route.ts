import { getVisitor, refusalFor, STAFF_ROLES } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { actionSchema, applyStaffAction } from "@/lib/staff/actions";
import { GroupingConflictError } from "@/lib/staff/grouping";

export async function POST(request: Request) {
  const visitor = getVisitor(process.env, request);
  const refusal = refusalFor(visitor, STAFF_ROLES);
  if (refusal) return refusal;
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return new Response(null, { status: 415 });
  const input = actionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: "Check your selection and try again." }, { status: 400 });
  try {
    await applyStaffAction(getDb(), visitor.persona!, input.data);
  } catch (error) {
    if (error instanceof GroupingConflictError) return Response.json({ error: error.message }, { status: 409 });
    console.error("Staff change failed", error instanceof Error ? error.name : "unknown");
    return Response.json(
      { error: "Could not save. Refresh and check whether this item has changed." },
      { status: 409 }
    );
  }
  if (input.data.type === "assign" || input.data.type === "group") startDueJobs();
  return new Response(null, { status: 204 });
}
