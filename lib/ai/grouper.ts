import type { CommentSource, MessageRole, ReportRating, ReportSource } from "@/lib/db/schema";

/** A report as the model sees it beside others: its reference, firm and words. */
export interface GrouperReport {
  reference: string;
  /** Null when the report is attributed to no firm. */
  firmName: string | null;
  rating: ReportRating | null;
  emailSubject: string | null;
  comment: string | null;
}

/** What the model is shown: one report's current evidence and the groups that exist. */
export interface GrouperInput {
  report: GrouperReport & {
    source: ReportSource;
    /** Who supplied the comment's wording. An accepted suggestion is Esquire's wording, not the attorney's. */
    commentAuthorship: CommentSource | null;
    /** The end of the conversation the report was made in, oldest first. */
    excerpt: { role: MessageRole; content: string }[];
  };
  /**
   * Every feedback group, approved or still proposed, with the reports in it
   * or proposed for it. The only groups that may be named as existing, and the
   * only reports that may be named as a duplicate.
   */
  groups: {
    id: string;
    title: string;
    /** False while the group itself is only a proposal. */
    approved: boolean;
    reports: GrouperReport[];
  }[];
}

export type GrouperPlacement =
  /** One of `GrouperInput.groups`, by id. */
  | { kind: "existing"; groupId: string }
  /** A group that does not exist yet, with the title it should have. */
  | { kind: "new"; title: string }
  | { kind: "stand_alone" };

export interface GrouperResult {
  placement: GrouperPlacement;
  /** Why this placement fits, in a plain sentence. */
  reason: string;
  /** A listed report this one looks like a duplicate of, and why. */
  duplicateOf: { reference: string; reason: string } | null;
}

/**
 * The seam for the model that proposes a feedback group for a report. The app
 * has a real adapter and a controllable fake. What it returns is only ever a
 * proposal: nothing joins a group until a staff member approves.
 */
export interface Grouper {
  proposeGroup(input: GrouperInput): Promise<GrouperResult>;
}
