// Server only. The Linear handoff routes as the app serves them.
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { getLinearDestination } from "./config";
import { createHandoffHandlers } from "./handler";
import { getLinear, linearAvailability } from "./providers";

export const handoffRoutes = createHandoffHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
  getLinear: () => getLinear(process.env),
  availability: () => linearAvailability(process.env),
  destination: () => getLinearDestination(process.env),
});
