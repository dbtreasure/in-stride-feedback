// The controllable stand-in for the classifier. It is only ever constructed
// in fake provider mode (see provider-mode.ts) and makes no network call.
import type { CommentSuggestions, TriggerOutcome } from "@/lib/db/schema";
import type { Classifier, ClassifierInput, ClassifierResult } from "./classifier";

/** One scripted answer. Steps are used in order, one per classified turn. */
export interface FakeClassifierStep {
  outcome: TriggerOutcome;
  /** `new`: a task not seen before. `latest`: the most recent existing task. */
  task?: "new" | "latest" | "none";
  title?: string;
  reason?: string;
  /** Throw instead of answering, as a provider outage would. */
  fail?: boolean;
}

const DEFAULT_SUGGESTIONS: CommentSuggestions = {
  terrible: "Fake suggestion for Terrible.",
  not_good: "Fake suggestion for Not good.",
  fine: "Fake suggestion for Fine.",
  great: "Fake suggestion for Great.",
};

/**
 * For a prompt raised by a correction or a complaint. It asks about the
 * original result and may be answered after the corrected one has arrived,
 * so these describe the original as it was and ask for nothing.
 */
const ORIGINAL_RESULT_SUGGESTIONS: CommentSuggestions = {
  terrible: "The first result left out part of what I asked for and did not say so.",
  not_good: "The first result left out part of what I asked for.",
  fine: "The first result was usable, but it left out part of what I asked for.",
  great: "The first result was useful as it stood.",
};

function suggestionsFor(outcome: TriggerOutcome): CommentSuggestions | null {
  if (outcome === "none") return null;
  return outcome === "correction_begun" || outcome === "complaint"
    ? ORIGINAL_RESULT_SUGGESTIONS
    : DEFAULT_SUGGESTIONS;
}

// Kept on globalThis so every route in the server process shares one script.
const state = globalThis as typeof globalThis & {
  __fakeClassifierScript?: FakeClassifierStep[];
};

export const fakeClassifierControl = {
  /** Replaces the script. With an empty script every turn is `none`. */
  setScript(steps: FakeClassifierStep[]): void {
    state.__fakeClassifierScript = [...steps];
  },
  remaining(): number {
    return state.__fakeClassifierScript?.length ?? 0;
  },
};

export const fakeClassifier: Classifier = {
  async classifyTurn(input: ClassifierInput): Promise<ClassifierResult> {
    const step = state.__fakeClassifierScript?.shift() ?? { outcome: "none" };
    if (step.fail) throw new Error("Fake classifier: scripted failure.");

    const target = step.outcome === "none" ? "none" : (step.task ?? "new");
    const latest = input.tasks.at(-1);
    return {
      outcome: step.outcome,
      taskId: target === "latest" ? (latest?.id ?? null) : null,
      newTaskTitle: target === "new" ? (step.title ?? "Scripted task") : null,
      reason: step.reason ?? `Fake classifier: scripted ${step.outcome}.`,
      suggestions: suggestionsFor(step.outcome),
    };
  },
};
