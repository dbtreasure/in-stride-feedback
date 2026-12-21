// Server only. The real classifier: one structured-output model call.
import { Agent, run } from "@openai/agents";
import { z } from "zod";
import { TRIGGER_OUTCOMES } from "@/lib/db/schema";
import type { Classifier, ClassifierInput, ClassifierResult } from "./classifier";
import { CLASSIFIER_INSTRUCTIONS } from "./classifier-instructions";

const resultSchema = z.object({
  outcome: z.enum(TRIGGER_OUTCOMES),
  taskId: z.string().nullable(),
  newTaskTitle: z.string().nullable(),
  reason: z.string(),
  suggestions: z
    .object({
      terrible: z.string(),
      not_good: z.string(),
      fine: z.string(),
      great: z.string(),
    })
    .nullable(),
});

const classifierAgent = new Agent({
  name: "Feedback prompt classifier",
  instructions: CLASSIFIER_INSTRUCTIONS,
  outputType: resultSchema,
});

/** The text the model is shown. Exported so its shape can be tested. */
export function buildClassifierInput(input: ClassifierInput): string {
  const tasks =
    input.tasks.length === 0
      ? "(none yet)"
      : input.tasks
          .map(
            (task) =>
              `- id: ${task.id} | title: ${task.title} | already prompted: ${task.prompted ? "yes" : "no"}`,
          )
          .join("\n");
  const transcript = input.messages
    .map(
      (message, index) =>
        `[${index + 1}] ${message.role === "user" ? "ATTORNEY" : "ESQUIRE"}:\n${message.content}`,
    )
    .join("\n\n");
  return `TASKS ALREADY RECOGNISED\n${tasks}\n\nCONVERSATION (oldest first; classify the last ESQUIRE turn)\n${transcript}`;
}

export const openAiClassifier: Classifier = {
  async classifyTurn(input: ClassifierInput): Promise<ClassifierResult> {
    const result = await run(classifierAgent, buildClassifierInput(input), {
      maxTurns: 1,
    });
    const output = result.finalOutput;
    if (!output) throw new Error("The classifier returned no result.");
    // The model can only name a task it was shown.
    const known = input.tasks.some((task) => task.id === output.taskId);
    return { ...output, taskId: known ? output.taskId : null };
  },
};
