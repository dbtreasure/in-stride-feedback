import { expect, test } from "@playwright/test";
import { actAs, enterEsquire, scriptClassifier, untilClassified } from "./support/app";

// The triage card, run against the actual app with the fake classifier, whose
// reason and suggested comments are fixed (lib/ai/fake-classifier.ts).

const SUGGESTION_NOT_GOOD = "The first result left out part of what I asked for.";
const COMMENT = `${SUGGESTION_NOT_GOOD} Two of the five files were skipped.`;

test("the missed-files report carries its comment, authorship and context into the triage card", async ({
  page,
}) => {
  await enterEsquire(page);
  await scriptClassifier(page, [
    { outcome: "incomplete_work", title: "Evidence matrix" },
    { outcome: "correction_begun", task: "latest" },
    { outcome: "complete_work", task: "latest" },
  ]);

  // The attorney plays the scenario until Esquire begins correcting its work.
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: review that misses two files" }).click(),
  );
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  const prompt = page.getByTestId("feedback-prompt");
  await expect(prompt).toHaveCount(1);

  // She rates the original result and edits Esquire's suggested comment.
  await prompt.getByRole("button", { name: "Not good" }).click();
  const reference = await prompt.getByTestId("report-reference").innerText();
  const field = prompt.getByLabel("What didn't work for you?");
  await field.click();
  await page.keyboard.press("Tab");
  await expect(field).toHaveValue(SUGGESTION_NOT_GOOD);
  await page.keyboard.type(" Two of the five files were skipped.");
  await prompt.getByRole("button", { name: "Send comment" }).click();
  await expect(prompt.getByText("Thanks, we added your comment.")).toBeVisible();

  // The conversation goes on after the report; none of it belongs on the card.
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Continue scenario" }).click(),
  );
  await expect(page.getByText("Corrected. Evidence matrix")).toBeVisible();

  // As herself, the attorney can load neither the card nor its data.
  const asAttorney = await page.request.get(`/api/inbox/reports/${reference}`);
  expect(asAttorney.status()).toBe(403);
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByText("In Stride is for triage and product staff.")).toBeVisible();
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await expect(page.getByText(COMMENT)).toHaveCount(0);

  // The triager opens the report from the Inbox.
  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox$/);
  await page
    .getByTestId("inbox-report")
    .filter({ hasText: reference })
    .locator(".subject")
    .click();
  await expect(page).toHaveURL(new RegExp(`/inbox/${reference}[?]back=`));

  const card = page.getByTestId("triage-card");
  await expect(card.getByTestId("triage-card-reference")).toHaveText(reference);
  await expect(card.getByTestId("triage-card-customer")).toHaveText("Maya Chen");
  await expect(card.getByTestId("triage-card-firm")).toHaveText("Northline Legal");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Not good");
  await expect(card.getByTestId("triage-card-comment")).toHaveText(COMMENT);
  await expect(card.getByTestId("triage-card-authorship")).toHaveText(
    "Suggested by Esquire, edited by the attorney",
  );

  // The excerpt runs up to the message that earned the prompt, and marks it.
  // The inline disclosure starts closed and can be reopened without navigating.
  const excerpt = page.getByTestId("triage-card-excerpt");
  await expect(excerpt).toBeHidden();
  await card.getByText("Conversation · 4 messages").click();
  await expect(excerpt).toBeVisible();
  const messages = excerpt.getByRole("listitem");
  await expect(messages).toHaveCount(4);
  await expect(messages.nth(1)).toContainText("Sources by file: Master Services Agreement");
  await expect(messages.nth(2)).toContainText("Why were those two files skipped?");
  await expect(messages.nth(3)).toContainText("I'm correcting that now.");
  await expect(messages.nth(3).getByTestId("triage-card-earned-prompt")).toBeVisible();
  await expect(page.getByTestId("triage-card-earned-prompt")).toHaveCount(1);
  await expect(page.getByText("Corrected. Evidence matrix")).toHaveCount(0);
  await card.getByText("Conversation · 4 messages").click();
  await expect(excerpt).toBeHidden();

  await expect(card.locator("details").filter({ hasText: "Source and account details" }).getByRole("button", { name: "PostHog Replay session" })).toBeVisible();
  // The reason is the one recorded when Esquire asked, before she answered.
  await expect(card.getByTestId("triage-card-trigger-outcome")).toHaveText(
    "Esquire began a correction",
  );
  await expect(card.getByTestId("triage-card-trigger-reason")).toHaveText(
    "Fake classifier: scripted correction_begun.",
  );

  // The product owner reads the same card, and its data.
  await page.getByRole("navigation", { name: "In Stride" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  await actAs(page, "Product owner");
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByTestId("triage-card-comment")).toHaveText(COMMENT);
  const asOwner = await page.request.get(`/api/inbox/reports/${reference}`);
  expect(asOwner.status()).toBe(200);
  expect(await asOwner.json()).toMatchObject({
    card: { reference, comment: COMMENT, commentAuthorship: "edited" },
  });
});

test("a report with a rating and no comment reads correctly on its triage card", async ({
  page,
}) => {
  await enterEsquire(page);
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Fine" }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await page.getByTestId("report-reference").innerText();

  await actAs(page, "Triager");
  await page.getByTestId("inbox-report").filter({ hasText: reference }).locator(".subject").click();

  const card = page.getByTestId("triage-card");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Fine");
  await expect(card.getByTestId("triage-card-comment")).toHaveText("No comment");
  await expect(card.getByTestId("triage-card-authorship")).toHaveCount(0);
  await expect(card.getByTestId("triage-card-transcript")).toHaveCount(0);
  await expect(card.locator("details").filter({ hasText: "Source and account details" }).getByRole("button", { name: "PostHog Replay session" })).toBeVisible();
  await expect(card.getByTestId("triage-card-trigger-reason")).toHaveText(
    "Esquire did not ask. The attorney sent this report unprompted.",
  );

  // A reference no report has is said plainly, with the way back.
  await page.goto("/inbox/ESQ-00000000");
  await expect(page.getByText("There is no report with the reference ESQ-00000000.")).toBeVisible();
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Back to Inbox" })).toBeVisible();
  await page.getByRole("navigation", { name: "In Stride" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox$/);
});
