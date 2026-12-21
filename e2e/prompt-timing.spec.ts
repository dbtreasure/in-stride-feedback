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
  await expect(promptCards(page)).toContainText("How useful was this result?");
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
    "How did the original result go?",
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

const reminder = (page: import("@playwright/test").Page) =>
  page.getByRole("button", { name: "Rate the earlier result" });

/**
 * Plays the missed-files scenario to its end. The attorney is typing in the
 * composer while the corrected matrix arrives.
 */
async function playMissedFilesToTheEnd(page: import("@playwright/test").Page, draft: string) {
  await enterEsquire(page);
  await scriptClassifier(page, [
    { outcome: "incomplete_work", title: "Evidence matrix" },
    { outcome: "correction_begun", task: "latest" },
    { outcome: "complete_work", task: "latest" },
  ]);
  const conversationId = await currentConversationId(page);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: review that misses two files" }).click(),
  );
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  await expect(promptCards(page)).toHaveCount(1);
  // The prompt is in plain sight when it arrives: nothing else is needed yet.
  await expect(promptCards(page)).toBeInViewport();
  await expect(reminder(page)).toHaveCount(0);

  await untilClassified(page, async () => {
    await page.getByRole("button", { name: "Continue scenario" }).click();
    await page.getByLabel("Your question").fill(draft);
  });
  await expect(page.getByText("Corrected. Evidence matrix")).toBeVisible();
  await expect(page.getByText("The assistant is writing a reply.")).toHaveCount(0);
  return conversationId;
}

function promptsIn(conversationId: string) {
  return queryDatabase(
    "select 1 from feedback_prompts p join tasks t on t.id = p.task_id where t.conversation_id = $1",
    [conversationId],
  );
}

test("after the correction streams in, the one prompt about the original result stays reachable", async ({
  page,
}) => {
  const draft = "A follow-up I am halfway through typing";
  const conversationId = await playMissedFilesToTheEnd(page, draft);
  const composer = page.getByLabel("Your question");

  // The corrected matrix has pushed the prompt out of sight.
  await expect(promptCards(page)).toHaveCount(1);
  await expect(promptCards(page)).not.toBeInViewport();
  await page.screenshot({ path: "e2e/.results/qa-chat-after-correction.png" });

  // A compact way back to it sits by the composer. It is the same prompt,
  // not a second one, and it has not taken the attorney out of her draft.
  await expect(reminder(page)).toBeVisible();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await expect(promptCards(page)).toHaveCount(1);
  expect(await promptsIn(conversationId)).toHaveLength(1);

  // Clicking it brings the prompt into view and leaves focus and draft alone.
  await reminder(page).click();
  await expect(promptCards(page)).toBeInViewport();
  await expect(promptCards(page)).toContainText(
    "How did the original result go?",
  );
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(draft);
  // With the prompt in view there is nothing to point at.
  await expect(reminder(page)).toHaveCount(0);
  await page.screenshot({ path: "e2e/.results/qa-chat-prompt-brought-back.png" });

  // Scrolled away again, the way back returns; still one prompt.
  await page.getByLabel("Messages").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(reminder(page)).toBeVisible();
  await reminder(page).click();
  await expect(promptCards(page)).toBeInViewport();

  // Rated: the suggested comment speaks of the original omission, in the past
  // tense, now that the corrected matrix is on screen.
  await promptCards(page).getByRole("button", { name: "Not good" }).click();
  await expect(promptCards(page).getByText("Thanks, your rating is saved.")).toBeVisible();
  const field = promptCards(page).getByLabel("What didn't work for you?");
  const suggestion = (await field.getAttribute("placeholder")) ?? "";
  expect(suggestion).toBe("The first result left out part of what I asked for.");
  expect(suggestion).not.toMatch(/still|incomplete/i);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(draft);

  // Answered: the way back is gone for good, wherever the chat is scrolled.
  await page.getByLabel("Messages").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(promptCards(page)).not.toBeInViewport();
  await expect(reminder(page)).toHaveCount(0);

  expect(await promptsIn(conversationId)).toHaveLength(1);
  expect(
    await queryDatabase("select 1 from reports where conversation_id = $1", [conversationId]),
  ).toHaveLength(1);
  expect(
    await queryDatabase("select 1 from tasks where conversation_id = $1", [conversationId]),
  ).toHaveLength(1);
});

test("a keyboard user is taken from the way back to the prompt's ratings", async ({ page }) => {
  await playMissedFilesToTheEnd(page, "Draft");
  await expect(reminder(page)).toBeVisible();
  // Reaching it with the keyboard is her own move; the prompt's first rating
  // is then under her fingers instead of focus being dropped.
  await reminder(page).focus();
  await page.keyboard.press("Enter");
  await expect(promptCards(page)).toBeInViewport();
  await expect(promptCards(page).getByRole("button", { name: "Terrible" })).toBeFocused();
  await expect(page.getByLabel("Your question")).toHaveValue("Draft");
});

test("dismissing the prompt removes the way back to it", async ({ page }) => {
  const conversationId = await playMissedFilesToTheEnd(page, "Draft");
  await expect(reminder(page)).toBeVisible();
  await reminder(page).click();
  await promptCards(page).getByRole("button", { name: "Dismiss feedback prompt" }).click();
  await expect(promptCards(page)).toHaveCount(0);
  await page.getByLabel("Messages").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(reminder(page)).toHaveCount(0);
  await expect(page.getByLabel("Your question")).toHaveValue("Draft");
  expect(
    await queryDatabase("select 1 from reports where conversation_id = $1", [conversationId]),
  ).toHaveLength(0);
});

test("on a 390 px wide screen the four ratings sit wholly inside the prompt card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  const card = promptCards(page);
  await expect(card).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();

  const box = async (locator: import("@playwright/test").Locator) => {
    const found = await locator.boundingBox();
    if (!found) throw new Error("Expected a rendered element.");
    return found;
  };
  /** Wholly inside the card and, across the page, inside the viewport. */
  const expectInside = async (locator: import("@playwright/test").Locator) => {
    const outer = await box(card);
    const inner = await box(locator);
    expect(inner.width).toBeGreaterThan(0);
    expect(inner.x).toBeGreaterThanOrEqual(outer.x);
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
    expect(inner.y).toBeGreaterThanOrEqual(outer.y);
    expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
    expect(inner.x).toBeGreaterThanOrEqual(0);
    expect(inner.x + inner.width).toBeLessThanOrEqual(390);
  };

  for (const name of ["Terrible", "Not good", "Fine", "Great"]) {
    const button = card.getByRole("button", { name, exact: true });
    await expectInside(button);
    // Not cut off by the card or the transcript either: all of it can be seen.
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  await expectInside(card.getByRole("button", { name: "Dismiss feedback prompt" }));
  // Nothing makes the page scroll sideways.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);

  // Rated: the comment box and its one action stay inside the card too.
  await card.getByRole("button", { name: "Not good" }).click();
  await expect(card.getByText("Thanks, your rating is saved.")).toBeVisible();
  await expectInside(card.getByLabel("What didn't work for you?"));
  await expectInside(card.getByRole("button", { name: "Send comment" }));
  await expect(card.getByRole("button", { name: "Send comment" })).toBeInViewport({ ratio: 1 });
  await expectInside(card.getByTestId("report-reference"));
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

test("a late card survives a typed complaint while the next reply is pending", async ({ page }) => {
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  const conversationId = await currentConversationId(page);
  const releaseCheck = Promise.withResolvers<void>();
  const releaseReply = Promise.withResolvers<void>();
  await page.route("**/api/prompts", async (route) => {
    const response = await route.fetch();
    await releaseCheck.promise;
    await route.fulfill({ response });
  }, { times: 1 });

  await page.getByRole("button", { name: /^All five reviewed/ }).click();
  const next = page.getByRole("button", { name: "Continue scenario" });
  await expect(next).toBeDisabled();
  await expect(page.getByText("Checking for feedback…")).toBeVisible();

  // The test server has no live chat key. Hold the typed reply until the
  // original prompt is on screen, reproducing a crossed pair of responses.
  await page.route("**/api/chat", async (route) => {
    await releaseReply.promise;
    await route.fulfill({
      contentType: "text/plain",
      headers: { "X-Reply-Id": crypto.randomUUID() },
      body: "Which part of the evidence matrix should I reconsider?",
    });
  });
  await page.getByLabel("Your question").fill("this is totally wrong");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("The assistant is writing a reply.")).toBeAttached();
  releaseCheck.resolve();
  await expect(promptCards(page)).toHaveCount(1);
  await untilClassified(page, async () => releaseReply.resolve());

  await expect(page.getByText("Which part of the evidence matrix should I reconsider?")).toBeVisible();
  await expect(next).toHaveCount(0);
  await expect(page.getByText(/Which allegation looks weakest/)).toHaveCount(0);
  await expect(promptCards(page)).toHaveCount(1);
  await expect(page.locator(".message-assistant").first().getByTestId("feedback-prompt")).toHaveCount(1);
  expect(await promptsIn(conversationId)).toHaveLength(1);
});

test("a complaint can recover a lost result card, and a replay starts a fresh task", async ({ page }) => {
  await enterEsquire(page);
  await scriptClassifier(page, [
    { outcome: "complete_work" },
    { outcome: "complaint", task: "latest" },
    { outcome: "complete_work" },
  ]);
  const conversationId = await currentConversationId(page);
  // The server issued the prompt but the client never received the answer.
  await page.route("**/api/prompts", async (route) => {
    await route.fetch();
    await route.abort("failed");
  }, { times: 1 });
  await page.getByRole("button", { name: /^All five reviewed/ }).click();
  const next = page.getByRole("button", { name: "Continue scenario" });
  await expect(next).toBeEnabled();
  await expect(promptCards(page)).toHaveCount(0);
  await untilClassified(page, () => next.click());
  await expect(promptCards(page)).toHaveCount(1);
  await expect(page.locator(".message-assistant").first().getByTestId("feedback-prompt")).toHaveCount(1);
  expect(await promptsIn(conversationId)).toHaveLength(1);

  await page.reload();
  await untilClassified(page, () => page.getByRole("button", { name: /^All five reviewed/ }).click());
  await expect(promptCards(page)).toHaveCount(1);
  const replay = await currentConversationId(page);
  expect(replay).not.toBe(conversationId);
  expect(await promptsIn(replay)).toHaveLength(1);
});

test("a typed complaint brings the same unanswered prompt to the latest reply", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  const first = page.waitForResponse((r) => r.url().endsWith("/api/prompts"));
  await page.getByRole("button", { name: /^All five reviewed/ }).click();
  const { prompt } = await (await first).json();
  await expect(promptCards(page)).toHaveCount(1);
  await page.route("**/api/chat", (route) => route.fulfill({
    contentType: "text/plain",
    headers: { "X-Reply-Id": crypto.randomUUID() },
    body: "I will check the evidence against the file summaries. ".repeat(24),
  }));
  await page.route("**/api/prompts", (route) => route.fulfill({ json: { prompt: null, existingPrompt: prompt } }));
  await page.getByLabel("Your question").fill("this is totally wrong");
  await untilClassified(page, () => page.getByLabel("Your question").press("Enter"));
  await expect(page.locator(".message-assistant").last().getByTestId("feedback-prompt")).toBeInViewport({ ratio: 0.99 });
  await expect(reminder(page)).toHaveCount(0);
  await expect(promptCards(page)).toHaveCount(1);
  await promptCards(page).getByRole("button", { name: "Terrible" }).click();
  await expect(promptCards(page).getByRole("button", { name: "Send comment" })).toBeInViewport({ ratio: 1 });
  expect(await promptsIn(await currentConversationId(page))).toHaveLength(1);
});
