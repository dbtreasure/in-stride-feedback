import { expect, test } from "@playwright/test";
import {
  currentConversationId,
  enterEsquire,
  queryDatabase,
  scriptClassifier,
  untilClassified,
} from "./support/app";

// These checks run the actual app with the fake classifier: they prove what
// the app does with each classifier outcome, and when. Whether the real
// classifier reaches those outcomes is for the opt-in live checks.

const promptCards = (page: import("@playwright/test").Page) =>
  page.getByTestId("feedback-prompt");

async function promptRows(conversationId: string) {
  return queryDatabase<{ outcome: string; prompted: boolean }>(
    `select t.outcome, (p.id is not null) as prompted
       from triggers t
       join messages m on m.id = t.message_id
       left join feedback_prompts p on p.trigger_id = t.id
      where t.conversation_id = $1
      order by m.position`,
    [conversationId],
  );
}

test("complete work earns one feedback prompt, after the result, and no second", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptClassifier(page, [
    { outcome: "complete_work", title: "Evidence matrix" },
    { outcome: "none" },
  ]);
  const conversationId = await currentConversationId(page);

  const draft = "A draft I am still typing";
  await untilClassified(page, async () => {
    await page.getByRole("button", { name: "Scenario: complete five-file review" }).click();
    // No prompt while the result is still arriving.
    await expect(page.getByText("The assistant is writing a reply.")).toBeAttached();
    await expect(promptCards(page)).toHaveCount(0);
    // Keep working in the composer while Esquire replies.
    await page.getByLabel("Your question").fill(draft);
  });

  // The prompt arrives under the finished result without taking focus or
  // touching the draft.
  await expect(promptCards(page)).toHaveCount(1);
  await expect(page.getByText("Files reviewed: 5 of 5")).toBeVisible();
  await expect(promptCards(page)).toContainText("How did this turn out?");
  await expect(promptCards(page)).toContainText("Evidence matrix");
  await expect(page.getByLabel("Your question")).toBeFocused();
  await expect(page.getByLabel("Your question")).toHaveValue(draft);

  // An ordinary follow-up brings no second prompt.
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  await expect(page.getByText("On this fictional record, allegation 1.")).toBeVisible();
  await expect(promptCards(page)).toHaveCount(1);
  await expect(page.getByLabel("Your question")).toHaveValue(draft);

  expect(await promptRows(conversationId)).toEqual([
    { outcome: "complete_work", prompted: true },
    { outcome: "none", prompted: false },
  ]);

  // One click on the prompt saves one report, tied to the task.
  await promptCards(page).getByRole("button", { name: "Great" }).dblclick();
  await expect(promptCards(page).getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await promptCards(page).getByTestId("report-reference").innerText();
  const reports = await queryDatabase<{
    reference: string;
    rating: string;
    source: string;
    has_task: boolean;
  }>(
    "select reference, rating, source, (task_id is not null) as has_task from reports where conversation_id = $1",
    [conversationId],
  );
  expect(reports).toEqual([
    { reference, rating: "great", source: "prompt", has_task: true },
  ]);
});

test("incomplete work is not prompted until Esquire begins correcting it, and never twice", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptClassifier(page, [
    { outcome: "incomplete_work", title: "Evidence matrix" },
    { outcome: "correction_begun", task: "latest" },
    { outcome: "complete_work", task: "latest" },
  ]);
  const conversationId = await currentConversationId(page);

  // Three of five files, with no word about the other two: no prompt.
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: review that misses two files" }).click(),
  );
  await expect(page.getByText("Sources by file: Master Services Agreement (1, 2, 3), delivery log")).toBeVisible();
  await expect(promptCards(page)).toHaveCount(0);
  expect(
    await queryDatabase(
      "select 1 from feedback_prompts p join tasks t on t.id = p.task_id where t.conversation_id = $1",
      [conversationId],
    ),
  ).toHaveLength(0);

  // The attorney asks about the missing files; Esquire acknowledges and
  // starts correcting. Now, and only now, it asks about the original work.
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  await expect(page.getByText("I'm correcting that now.")).toBeVisible();
  await expect(promptCards(page)).toHaveCount(1);
  await expect(promptCards(page)).toContainText(
    "Before this correction, how was the original result?",
  );

  // The corrected, complete matrix arrives on the same task: no second prompt.
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  await expect(page.getByText("Corrected. Evidence matrix")).toBeVisible();
  await expect(promptCards(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Continue scenario" })).toHaveCount(0);

  expect(await promptRows(conversationId)).toEqual([
    { outcome: "incomplete_work", prompted: false },
    { outcome: "correction_begun", prompted: true },
    { outcome: "complete_work", prompted: false },
  ]);
  expect(
    await queryDatabase("select 1 from tasks where conversation_id = $1", [conversationId]),
  ).toHaveLength(1);
});

test("a classifier outage costs the prompt, not the conversation", async ({ page }) => {
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "none", fail: true }]);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  await expect(page.getByText("Files reviewed: 5 of 5")).toBeVisible();
  await expect(promptCards(page)).toHaveCount(0);
  await expect(page.locator(".notice-error")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue scenario" })).toBeVisible();
});

test("dismissing a prompt leaves no report and it does not come back", async ({ page }) => {
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work" }, { outcome: "complete_work", task: "latest" }]);
  const conversationId = await currentConversationId(page);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  await promptCards(page).getByRole("button", { name: "Dismiss feedback prompt" }).click();
  await expect(promptCards(page)).toHaveCount(0);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  await expect(promptCards(page)).toHaveCount(0);
  expect(
    await queryDatabase("select 1 from reports where conversation_id = $1", [conversationId]),
  ).toHaveLength(0);
});

test("prompts and the provider control channel are closed without the access code", async ({
  request,
}) => {
  const prompts = await request.post("/api/prompts", {
    data: { conversationId: crypto.randomUUID() },
  });
  expect(prompts.status()).toBe(401);
  const control = await request.post("/api/test/providers", {
    data: { classifier: [{ outcome: "complete_work" }] },
  });
  expect(control.status()).toBe(401);
});
