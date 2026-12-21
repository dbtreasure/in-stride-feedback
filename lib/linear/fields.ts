import { z } from "zod";
import { MAX_LINEAR_SELECTIONS } from "./content";

const ids = z.array(z.uuid()).max(MAX_LINEAR_SELECTIONS).refine((values) => new Set(values).size === values.length);

/** Allow only the reviewed metadata, never arbitrary Linear mutation input. */
export const linearFieldsSchema = z.strictObject({
  assigneeId: z.uuid().optional(),
  noProject: z.boolean().optional(),
  labelIds: ids.optional(),
  cycleId: z.uuid().optional(),
  estimate: z.number().int().min(0).max(64).optional(),
  dueDate: z.iso.date().optional(),
  projectMilestoneId: z.uuid().optional(),
  parentId: z.uuid().optional(),
  relation: z.enum(["related", "blocks", "blocked_by", "duplicate"]).optional(),
  relatedId: z.uuid().optional(),
  subscriberIds: ids.optional(),
}).refine((fields) => !(fields.noProject && fields.projectMilestoneId), "A milestone needs a project.")
  .refine((fields) => Boolean(fields.relatedId) === Boolean(fields.relation), "Select a relation and an issue together.");

export type LinearFields = z.infer<typeof linearFieldsSchema>;
export type LinearOption = { id: string; name: string };
export type LinearOptions = Record<"members" | "labels" | "cycles" | "milestones" | "issues", LinearOption[]>;
