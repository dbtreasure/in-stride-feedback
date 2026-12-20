import type {
  CommentSuggestions,
  MessageRole,
  TriggerOutcome,
} from "@/lib/db/schema";

/** What the classifier is shown about one conversation. */
export interface ClassifierInput {
  /** Oldest first. The last message is the Esquire turn being classified. */
  messages: { role: MessageRole; content: string }[];
  /** Tasks already recognised in this conversation, oldest first. */
  tasks: { id: string; title: string; prompted: boolean }[];
}

export interface ClassifierResult {
  outcome: TriggerOutcome;
  /** An existing task this turn concerns, from `ClassifierInput.tasks`. */
  taskId: string | null;
  /** A short title when the turn delivers work that is not an existing task. */
  newTaskTitle: string | null;
  /** Why the classifier reached this outcome. Shown to staff, never to the attorney. */
  reason: string;
  suggestions: CommentSuggestions | null;
}

/**
 * The seam for the model that decides whether an Esquire turn warrants a
 * feedback prompt. The app has a real adapter and a controllable fake.
 */
export interface Classifier {
  classifyTurn(input: ClassifierInput): Promise<ClassifierResult>;
}

/** Outcomes that may lead to a feedback prompt. */
export const PROMPTING_OUTCOMES: readonly TriggerOutcome[] = [
  "complete_work",
  "correction_begun",
  "complaint",
];
