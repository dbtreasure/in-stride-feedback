import { expect, test, type Page } from "@playwright/test";
import {
  currentConversationId,
  enterEsquire,
  queryDatabase,
  scriptClassifier,
  untilClassified,
} from "./support/app";

// The comment box that follows a rating, run against the actual app with the
// fake classifier, whose suggested comments are fixed (lib/ai/fake-classifier.ts).

const SUGGESTION_NOT_GOOD = "Fake suggestion for Not good.";
const SUGGESTION_GREAT = "Fake suggestion for Great.";
const DRAFT = "A question I am halfway through typing";

const promptCard = (page: Page) => page.getByTestId("feedback-prompt");
const composer = (page: Page) => page.getByLabel("Your question");

interface ReportRow {
  reference: string;
  rating: string;
  source: string;
  comment: string | null;
  comment_source: string | null;
}

function reportsIn(conversationId: string) {
  return queryDatabase<ReportRow>(
    "select reference, rating, source, comment, comment_source from reports where conversation_id = $1",
    [conversationId],
  );
}

/** Esquire delivers work and prompts; the attorney is mid-draft in the composer. */
async function promptedWithDraft(page: Page): Promise<string> {
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  const conversationId = await currentConversationId(page);
  await untilClassified(page, async () => {
    await page.getByRole("button", { name: "Scenario: complete five-file review" }).click();
    await composer(page).fill(DRAFT);
  });
  await expect(promptCard(page)).toHaveCount(1);
  await expect(composer(page)).toBeFocused();
  return conversationId;
}

function commentPosted(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/reports/comment") &&
      response.request().method() === "POST",
  );
}

test("accept: the suggestion is sent unchanged without leaving the chat composer", async ({
  page,
}) => {
  const conversationId = await promptedWithDraft(page);

  await promptCard(page).getByRole("button", { name: "Not good" }).click();

  // The comment box opens at once, with the question for this rating.
  await expect(promptCard(page).getByText("Thanks, your rating is saved.")).toBeVisible();
  const field = promptCard(page).getByLabel("What didn't work for you?");
  await expect(field).toBeVisible();
  await expect(promptCard(page).getByText("Send our suggestion or type your own.")).toBeVisible();
  // The suggestion is shown gray, as a placeholder: the field itself is empty.
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", SUGGESTION_NOT_GOOD);
  // The attorney is still in the composer, draft untouched.
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(DRAFT);

  // The rating is already a report, before any comment.
  const reference = await promptCard(page).getByTestId("report-reference").innerText();
  expect(await reportsIn(conversationId)).toEqual([
    { reference, rating: "not_good", source: "prompt", comment: null, comment_source: null },
  ]);

  const posted = commentPosted(page);
  await promptCard(page).getByRole("button", { name: "Send comment" }).click();
  const response = await posted;
  expect(response.status()).toBe(201);
  // The attorney's browser hears nothing internal back.
  expect(await response.json()).toEqual({
    report: { reference, rating: "not_good", comment: SUGGESTION_NOT_GOOD },
  });

  // Thanked in place; the box is gone and the composer is as it was.
  await expect(promptCard(page).getByText("Thanks, we added your comment.")).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect(promptCard(page).getByRole("button", { name: "Send comment" })).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(DRAFT);

  expect(await reportsIn(conversationId)).toEqual([
    {
      reference,
      rating: "not_good",
      source: "prompt",
      comment: SUGGESTION_NOT_GOOD,
      comment_source: "accepted",
    },
  ]);
});

test("Tab accepts the suggestion for editing; clearing it empties the field and disables sending", async ({
  page,
}) => {
  const conversationId = await promptedWithDraft(page);
  await promptCard(page).getByRole("button", { name: "Great" }).click();

  const field = promptCard(page).getByLabel("What worked well?");
  const send = promptCard(page).getByRole("button", { name: "Send comment" });
  await expect(field).toHaveAttribute("placeholder", SUGGESTION_GREAT);
  await expect(send).toBeEnabled();

  // Tab in the field turns the gray suggestion into editable text.
  await field.click();
  await page.keyboard.press("Tab");
  await expect(field).toHaveValue(SUGGESTION_GREAT);
  await expect(field).toBeFocused();

  // Clearing the edit leaves the field empty: the suggestion does not come
  // back, and there is nothing to send.
  await field.fill("");
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", "");
  await expect(send).toBeDisabled();

  await field.fill(`${SUGGESTION_GREAT} It caught the delivery log too.`);
  await expect(send).toBeEnabled();
  await send.click();
  await expect(promptCard(page).getByText("Thanks, we added your comment.")).toBeVisible();
  await expect(composer(page)).toHaveValue(DRAFT);

  const rows = await reportsIn(conversationId);
  expect(rows).toHaveLength(1);
  // Cleared and typed afresh, this is the attorney's own writing even though
  // it began from the suggestion earlier.
  expect(rows[0]).toMatchObject({
    rating: "great",
    comment: `${SUGGESTION_GREAT} It caught the delivery log too.`,
    comment_source: "written",
  });
});

test("edit: an accepted suggestion that is then changed is recorded as edited", async ({
  page,
}) => {
  const conversationId = await promptedWithDraft(page);
  await promptCard(page).getByRole("button", { name: "Not good" }).click();

  const field = promptCard(page).getByLabel("What didn't work for you?");
  await field.click();
  await page.keyboard.press("Tab");
  await expect(field).toHaveValue(SUGGESTION_NOT_GOOD);
  await page.keyboard.type(" Two files were missing.");
  await promptCard(page).getByRole("button", { name: "Send comment" }).click();
  await expect(promptCard(page).getByText("Thanks, we added your comment.")).toBeVisible();
  await expect(composer(page)).toHaveValue(DRAFT);

  expect(await reportsIn(conversationId)).toMatchObject([
    {
      rating: "not_good",
      comment: `${SUGGESTION_NOT_GOOD} Two files were missing.`,
      comment_source: "edited",
    },
  ]);
});

test("typing or pasting replaces the suggestion and is recorded as written", async ({ page }) => {
  const conversationId = await promptedWithDraft(page);
  await promptCard(page).getByRole("button", { name: "Not good" }).click();

  const field = promptCard(page).getByLabel("What didn't work for you?");
  await field.click();
  // Inserted in one go, as a paste is.
  await page.keyboard.insertText("The matrix left out the invoices.");
  await expect(field).toHaveValue("The matrix left out the invoices.");

  await promptCard(page).getByRole("button", { name: "Send comment" }).click();
  await expect(promptCard(page).getByText("Thanks, we added your comment.")).toBeVisible();
  await expect(composer(page)).toHaveValue(DRAFT);

  expect(await reportsIn(conversationId)).toMatchObject([
    { comment: "The matrix left out the invoices.", comment_source: "written" },
  ]);
});

test("dismiss: the x discards the unsent comment and keeps the rating", async ({ page }) => {
  const conversationId = await promptedWithDraft(page);
  await promptCard(page).getByRole("button", { name: "Terrible" }).click();

  const field = promptCard(page).getByLabel("What went wrong?");
  await field.fill("Something I decide not to send");
  await promptCard(page).getByRole("button", { name: "Dismiss feedback prompt" }).click();

  await expect(promptCard(page)).toHaveCount(0);
  await expect(page.getByText("Something I decide not to send")).toHaveCount(0);
  await expect(composer(page)).toHaveValue(DRAFT);

  expect(await reportsIn(conversationId)).toMatchObject([
    { rating: "terrible", source: "prompt", comment: null, comment_source: null },
  ]);
});

test("dismiss straight after rating never takes focus from the composer", async ({ page }) => {
  const conversationId = await promptedWithDraft(page);
  await promptCard(page).getByRole("button", { name: "Fine" }).click();
  await expect(promptCard(page).getByLabel("What could have been better?")).toBeVisible();
  await promptCard(page).getByRole("button", { name: "Dismiss feedback prompt" }).click();
  await expect(promptCard(page)).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(DRAFT);
  expect(await reportsIn(conversationId)).toMatchObject([{ rating: "fine", comment: null }]);
});

test("the feedback form asks the question with an empty box and no suggestion", async ({
  page,
}) => {
  await enterEsquire(page);
  const conversationId = await currentConversationId(page);
  await composer(page).fill(DRAFT);

  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Not good" }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();

  const field = page.getByLabel("What didn't work for you?");
  const send = page.getByRole("button", { name: "Send comment" });
  await expect(field).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", "");
  await expect(page.getByText("Send our suggestion or type your own.")).toHaveCount(0);
  await expect(send).toBeDisabled();
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(DRAFT);

  await field.fill("The export lost my headings.");
  await send.click();
  await expect(page.getByText("Thanks, we added your comment.")).toBeVisible();
  await expect(composer(page)).toHaveValue(DRAFT);

  const rows = await reportsIn(conversationId);
  expect(rows).toMatchObject([
    {
      rating: "not_good",
      source: "form",
      comment: "The export lost my headings.",
      comment_source: "written",
    },
  ]);

  // One comment per report: the same words again are already saved, other
  // words are refused, and the report is unchanged.
  const reference = rows[0]?.reference;
  const again = await page.request.post("/api/reports/comment", {
    data: { reference, conversationId, comment: "The export lost my headings.", basis: "own" },
  });
  expect(again.status()).toBe(200);
  const different = await page.request.post("/api/reports/comment", {
    data: { reference, conversationId, comment: "Actually, something else.", basis: "own" },
  });
  expect(different.status()).toBe(409);
  expect(await reportsIn(conversationId)).toEqual(rows);
});

test("dismissing the feedback form discards the unsent comment and keeps the rating", async ({
  page,
}) => {
  await enterEsquire(page);
  const conversationId = await currentConversationId(page);

  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Great" }).click();
  await page.getByLabel("What worked well?").fill("Words I will not send");
  await page.getByRole("button", { name: "Dismiss feedback form" }).click();
  await expect(page.getByLabel("What worked well?")).toHaveCount(0);

  // Opening the form again shows the saved rating and no leftover text.
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  await expect(page.getByTestId("saved-rating")).toHaveText("Great");
  await expect(page.getByLabel("What worked well?")).toHaveCount(0);
  await expect(page.getByText("Words I will not send")).toHaveCount(0);

  expect(await reportsIn(conversationId)).toMatchObject([
    { rating: "great", source: "form", comment: null, comment_source: null },
  ]);
});

test("comments are closed to anyone without the access code", async ({ request }) => {
  const response = await request.post("/api/reports/comment", {
    data: {
      reference: "ESQ-0123ABCD",
      conversationId: crypto.randomUUID(),
      comment: "Hello",
      basis: "own",
    },
  });
  expect(response.status()).toBe(401);
});

test("at 390 wide the comment's own Send stays in view with its field, clear of the composer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await promptedWithDraft(page);
  await promptCard(page).getByRole("button", { name: "Not good" }).click();
  await expect(promptCard(page).getByText("Thanks, your rating is saved.")).toBeVisible();
  const field = promptCard(page).getByLabel("What didn't work for you?");
  const send = promptCard(page).getByRole("button", { name: "Send comment" });
  const messages = page.getByLabel("Messages");
  const composerSend = page.getByRole("button", { name: "Send", exact: true });

  /** The field and its Send both show inside the messages, above the composer's Send. */
  async function together(): Promise<void> {
    await expect(send).toBeVisible();
    const [around, fieldBox, sendBox, other] = await Promise.all([
      messages.boundingBox(),
      field.boundingBox(),
      send.boundingBox(),
      composerSend.boundingBox(),
    ]);
    if (!around || !fieldBox || !sendBox || !other) throw new Error("a control has no box");
    const bottom = around.y + around.height;
    expect(fieldBox.y).toBeGreaterThanOrEqual(around.y);
    expect(fieldBox.y + fieldBox.height).toBeLessThanOrEqual(sendBox.y + 1);
    expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(bottom + 1);
    expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(other.y);
    // The button is what a tap at its middle reaches: nothing covers it.
    const reached = await send.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit !== null && button.contains(hit);
    });
    expect(reached).toBe(true);
  }

  // Focused, from wherever the conversation was scrolled to.
  for (const from of ["top", "bottom"] as const) {
    await composer(page).focus();
    await messages.evaluate((el, to) => el.scrollTo(0, to === "top" ? 0 : el.scrollHeight), from);
    await field.focus();
    await together();
  }
  // The window shrinks under the focused field, as when a phone's keyboard opens.
  for (const height of [620, 520]) {
    await page.setViewportSize({ width: 390, height });
    await expect(async () => together()).toPass({ timeout: 3_000 });
  }
  // Filled, by typing.
  await field.pressSequentially("Two files were left out.");
  await together();
  await send.click();
  await expect(promptCard(page).getByText("Thanks, we added your comment.")).toBeVisible();
});
