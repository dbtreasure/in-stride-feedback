import { expect, test, type Page } from "@playwright/test";
import { actAs, currentConversationId, enterEsquire } from "./support/app";

// Internal comments, internal upvotes and escalation on a triage card, run
// against the actual app: staff discuss a report, customer demand does not
// move, and the attorney gets none of it.

const NOTE = "Zebra-note: same root cause as the ingestion timeout.";
const REPLY = "Quokka-reply: agreed, I will look this week.";
const REASON = "Walrus-reason: the firm's trial ends on Friday.";
const REFUSAL = "In Stride is for triage and product staff.";

/** The Inbox's data exactly as the server gives it: every report, in order. */
async function inboxData(page: Page): Promise<string> {
  const response = await page.request.get("/api/inbox/reports");
  expect(response.status()).toBe(200);
  return response.text();
}

async function inboxReferences(page: Page): Promise<string[]> {
  return page.getByTestId("inbox-report-reference").allInnerTexts();
}

test("staff upvote, discuss and escalate a report; customer counts stay put and the attorney is refused", async ({
  page,
}) => {
  // The attorney sends two reports; staff will gather around the older one.
  await enterEsquire(page);
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Not good" }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await page.getByTestId("report-reference").innerText();
  const conversationId = await currentConversationId(page);
  const second = await page.request.post("/api/reports", {
    data: { submissionKey: crypto.randomUUID(), rating: "fine", conversationId: crypto.randomUUID() },
  });
  expect(second.status()).toBe(201);

  // The triager notes the Inbox as it stands, then opens the card.
  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox$/);
  const dataBefore = await inboxData(page);
  const rowsBefore = await inboxReferences(page);
  expect(rowsBefore.length).toBeGreaterThanOrEqual(2);
  expect(rowsBefore.indexOf(reference)).toBeGreaterThan(0);
  await page.getByRole("link", { name: reference }).click();

  const internal = page.getByTestId("internal");
  const tally = internal.getByTestId("internal-upvote-tally");
  await expect(tally).toHaveText("0 internal upvotes");
  await expect(internal.getByText("No internal comments yet")).toBeVisible();

  // One upvote each: a second click takes it back rather than adding another.
  await internal.getByRole("button", { name: "Upvote", exact: true }).click();
  await expect(tally).toHaveText("1 internal upvote");
  await expect(internal.getByRole("button", { name: "Upvoted" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await internal.getByRole("button", { name: "Upvoted" }).click();
  await expect(tally).toHaveText("0 internal upvotes");
  await internal.getByRole("button", { name: "Upvote", exact: true }).click();
  await expect(tally).toHaveText("1 internal upvote");
  await expect(internal.getByTestId("internal-upvote-voters")).toContainText("Tomas Reyes");

  await internal.getByLabel("Add an internal comment").fill(NOTE);
  await internal.getByRole("button", { name: "Add comment" }).click();
  const thread = internal.getByTestId("internal-thread").getByRole("listitem");
  await expect(thread).toHaveCount(1);
  await expect(thread.first()).toContainText("Tomas Reyes");
  await expect(thread.first()).toContainText(NOTE);

  await internal.getByText("Request urgent product review").click();
  await internal.getByLabel("Why should a product owner look promptly?").fill(REASON);
  await internal.getByRole("button", { name: "Escalate" }).click();
  const escalation = internal.getByTestId("internal-escalation");
  await expect(escalation).toContainText("Urgent review requested by Tomas Reyes");
  await expect(internal.getByTestId("internal-escalation-reason")).toHaveText(REASON);
  await expect(internal.getByRole("button", { name: "Escalate" })).toHaveCount(0);

  // The attorney's own words on the card are untouched.
  await expect(page.getByTestId("triage-card-comment")).toHaveText("No comment");

  // Customer demand has not moved: same reports, same order, same data.
  await page.getByRole("navigation", { name: "In Stride" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  expect(await inboxReferences(page)).toEqual(rowsBefore);
  expect(await inboxData(page)).toBe(dataBefore);

  // The product owner reads the thread and the reason, and replies in it.
  await actAs(page, "Product owner");
  await page.goto(`/inbox/${reference}`);
  await expect(tally).toHaveText("1 internal upvote");
  await expect(internal.getByTestId("internal-escalation-reason")).toHaveText(REASON);
  await expect(internal.getByRole("button", { name: "Escalate" })).toHaveCount(0);
  await expect(thread.first()).toContainText(NOTE);
  await internal.getByLabel("Reply in this thread").fill(REPLY);
  await internal.getByRole("button", { name: "Reply" }).click();
  await expect(thread).toHaveCount(2);
  await expect(thread.nth(1)).toContainText("Ingrid Solberg");
  await expect(thread.nth(1)).toContainText(REPLY);
  await internal.getByRole("button", { name: "Upvote", exact: true }).click();
  await expect(tally).toHaveText("2 internal upvotes");

  // It is all saved: a reload shows the same card.
  await page.reload();
  await expect(tally).toHaveText("2 internal upvotes");
  await expect(thread).toHaveCount(2);
  await expect(internal.getByRole("button", { name: "Upvoted" })).toBeVisible();
  expect(await inboxData(page)).toBe(dataBefore);

  // Back as the attorney: no page, no data, and no way to add to any of it.
  await actAs(page, "Attorney");
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByText(REFUSAL)).toBeVisible();
  await expect(page.getByTestId("internal")).toHaveCount(0);
  for (const word of [NOTE, REPLY, REASON]) await expect(page.getByText(word)).toHaveCount(0);

  const base = `/api/inbox/reports/${reference}`;
  const refused = [
    await page.request.get(base),
    await page.request.post(`${base}/internal-comments`, { data: { body: "Hello from the attorney" } }),
    await page.request.put(`${base}/upvote`),
    await page.request.delete(`${base}/upvote`),
    await page.request.post(`${base}/escalation`, { data: { reason: "Please hurry" } }),
  ];
  for (const response of refused) {
    expect(response.status()).toBe(403);
    expect(await response.text()).not.toMatch(/Zebra|Quokka|Walrus|upvote|internal/i);
  }

  // What she may read about her own report carries nothing internal.
  const own = await page.request.get(`/api/reports?conversationId=${conversationId}`);
  expect(own.status()).toBe(200);
  const ownBody = await own.text();
  expect(ownBody).toContain(reference);
  expect(ownBody).not.toMatch(/Zebra|Quokka|Walrus|upvote|internal|escalat|Tomas|Ingrid/i);

  // Her attempts changed nothing for staff.
  await actAs(page, "Triager");
  await page.goto(`/inbox/${reference}`);
  await expect(tally).toHaveText("2 internal upvotes");
  await expect(thread).toHaveCount(2);
});
