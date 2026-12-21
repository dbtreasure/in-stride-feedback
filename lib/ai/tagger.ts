import type {
  CommentSource,
  MessageRole,
  ReportRating,
  ReportSource,
  TriggerOutcome,
} from "@/lib/db/schema";

/** What the model is shown about one report: its current evidence and the tag list. */
export interface TaggerInput {
  source: ReportSource;
  rating: ReportRating | null;
  emailSubject: string | null;
  comment: string | null;
  /** Who supplied the comment's wording. An accepted suggestion is Esquire's wording, not the attorney's. */
  commentAuthorship: CommentSource | null;
  /** What the classifier recorded when Esquire asked for the rating, if it asked. */
  trigger: { outcome: TriggerOutcome; reason: string } | null;
  /** The end of the conversation the report was made in, oldest first. */
  excerpt: { role: MessageRole; content: string }[];
  /** The only tags that may be proposed. */
  tags: { id: string; label: string; description: string }[];
}

export interface TaggerResult {
  potentialUrgency?: boolean;
  /** Tags from `TaggerInput.tags`, each with the reason it fits. May be empty. */
  tags: { tagId: string; reason: string }[];
}

/**
 * The seam for the model that proposes tags for a report. The app has a real
 * adapter and a controllable fake. What it returns is only ever a proposal.
 */
export interface Tagger {
  proposeTags(input: TaggerInput): Promise<TaggerResult>;
}
