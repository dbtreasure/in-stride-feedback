import type { PersonaRole } from "@/lib/db/schema";

// Rules of a triage card's internal material that the browser and the server
// share. Plain values only, so a client component may import this.

export const MAX_INTERNAL_COMMENT_CHARS = 4000;
export const MAX_ESCALATION_REASON_CHARS = 2000;

/** Escalation is a triager's request to a product owner (see GLOSSARY.md). */
export const ESCALATING_ROLES: readonly PersonaRole[] = ["triager", "product_owner"];
