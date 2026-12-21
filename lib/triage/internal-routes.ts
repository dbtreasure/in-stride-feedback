import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { createInternalHandlers } from "./internal-handler";

/** The app's own internal material routes, wired to the real visitor and database. Server only. */
export const internalRoutes = createInternalHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});
