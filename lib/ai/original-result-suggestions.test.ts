import { afterEach, describe, expect, it } from "vitest";
import type { CommentSuggestions } from "@/lib/db/schema";
import { CLASSIFIER_INSTRUCTIONS } from "./classifier-instructions";
import { fakeClassifier, fakeClassifierControl } from "./fake-classifier";

// A feedback prompt raised by a correction or a complaint asks about the
// ORIGINAL result. By the time the attorney answers, the corrected result may
// be on screen, so a suggested comment must describe the original as it was.

const input = {
  messages: [
    { role: "user" as const, content: "Use all five files." },
    { role: "assistant" as const, content: "Here is the matrix." },
    { role: "user" as const, content: "Two files are missing." },
    { role: "assistant" as const, content: "You're right. I'm correcting that now." },
  ],
  tasks: [{ id: "task-1", title: "Evidence matrix", prompted: false }],
};

async function suggestionsFor(outcome: "correction_begun" | "complaint" | "complete_work") {
  fakeClassifierControl.setScript([{ outcome, task: "latest" }]);
  const { suggestions } = await fakeClassifier.classifyTurn(input);
  if (!suggestions) throw new Error("The fake classifier should suggest comments.");
  return suggestions;
}

afterEach(() => fakeClassifierControl.setScript([]));

describe("the fake classifier's suggested comments", () => {
  it.each(["correction_begun", "complaint"] as const)(
    "describe the original result in the past tense for %s",
    async (outcome) => {
      const suggestions = await suggestionsFor(outcome);
      for (const rating of ["terrible", "not_good", "fine", "great"] as const) {
        const comment = suggestions[rating];
        expect(comment).toMatch(/^The first result (was|left out)\b/);
        // Never that the work is unfinished now, and never a request to fix it.
        expect(comment).not.toMatch(/\b(still|incomplete|unfinished|is missing|are missing)\b/i);
        expect(comment).not.toMatch(/\bplease\b|\b(fix|redo|add|include|finish)\b/i);
        expect(comment.length).toBeLessThanOrEqual(160);
      }
      // What was wrong with it is named for every rating that found fault.
      for (const rating of ["terrible", "not_good", "fine"] as const) {
        expect(suggestions[rating]).toContain("left out part of what I asked for");
      }
    },
  );

  it("stay as they were for work that is prompted when it is delivered", async () => {
    expect(await suggestionsFor("complete_work")).toEqual<CommentSuggestions>({
      terrible: "Fake suggestion for Terrible.",
      not_good: "Fake suggestion for Not good.",
      fine: "Fake suggestion for Fine.",
      great: "Fake suggestion for Great.",
    });
  });
});

describe("the real classifier's instructions", () => {
  // This proves the rule is given to the model, not that the model obeys it.
  it("tell it to describe the original result as it was for a correction or a complaint", () => {
    const rule = CLASSIFIER_INSTRUCTIONS.split("\n\n").find((paragraph) =>
      paragraph.startsWith('For "correction_begun" and "complaint"'),
    );
    expect(rule).toBeDefined();
    expect(rule).toContain("ORIGINAL result");
    expect(rule).toContain("past tense");
    expect(rule).toMatch(/never (say|claim)[^.]*still/i);
    expect(rule).toMatch(/never ask Esquire to/i);
  });
});
