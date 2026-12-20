// What the browser needs to know about comments. Kept free of database code
// so client components can import it.
import type { ReportRating } from "@/lib/db/schema";

/** The longest comment a report takes; the database enforces the same limit. */
export const COMMENT_MAX_CHARS = 4000;

/** The question the comment box asks, specific to the rating just given. */
export const COMMENT_QUESTIONS: Record<ReportRating, string> = {
  terrible: "What went wrong?",
  not_good: "What didn't work for you?",
  fine: "What could have been better?",
  great: "What worked well?",
};
