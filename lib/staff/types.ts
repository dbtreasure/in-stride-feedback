import type { InboxRow } from "@/lib/inbox/rows";
import type { GroupReview } from "@/lib/groups/view";
import type { BoardLane, LinearLink, OwnerLane } from "@/lib/kanban/view";

export type GroupMatch = { reference: string; groupId: string };

export type GroupingAction =
  | { type: "group"; references: string[]; title: string; groupId?: string; excluded?: GroupMatch[] }
  | { type: "assign"; assignments: GroupMatch[]; excluded?: GroupMatch[] }
  | { type: "split"; reference: string };

export type StaffAction =
  | GroupingAction
  | { type: "read"; reference: string; read: boolean }
  | { type: "archive"; references: string[]; archived: boolean }
  | { type: "vote"; key: string; voted: boolean }
  | { type: "urgency"; key: string; urgent: boolean; reason?: string }
  | { type: "stage"; key: string; lane: OwnerLane | "urgent" }
  | { type: "note"; key: string; body: string };

export type StaffFacts = {
  key: string;
  archived: boolean;
  aiFlagged: boolean;
  escalated: boolean;
  voters: string[];
  hasVoted: boolean;
  lane: BoardLane;
  linear: LinearLink | null;
};
export type StaffReport = InboxRow &
  StaffFacts & {
    customerName: string | null;
    createdAt: string;
    acknowledgedBy: string | null;
    tags: string[];
    groupId: string | null;
  };
export type StaffGroup = StaffFacts & {
  id: string;
  title: string;
  references: string[];
  notes: { author: string; body: string }[];
};
export type StaffData = {
  reports: StaffReport[];
  groups: StaffGroup[];
  review: GroupReview;
};
