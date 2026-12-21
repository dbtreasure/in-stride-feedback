// Server only. What staff have recorded about the board's cards that the
// Kanban does not own: archiving, AI urgency flags and who supports what.
import type { Db } from "@/lib/db/client";
import type { BoardViewer } from "./view";

/** One card's staff facts, keyed by `report:<reference>` or `group:<id>`. */
export type StaffFact = {
  archived: boolean;
  aiFlagged: boolean;
  /** The ids of the staff members who voted for exactly this report or group. */
  voters: string[];
  /** Whether the viewer is one of them. */
  hasVoted: boolean;
};

export type StaffFacts = Map<string, StaffFact>;

/** The shape of `staffFacts` in lib/staff/board.ts. */
export type ReadStaffFacts = (db: Db, viewer: BoardViewer) => Promise<StaffFacts>;

