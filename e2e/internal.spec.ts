import { expect, test, type Page } from "@playwright/test";
import { actAs, currentConversationId, enterEsquire } from "./support/app";

// Internal comments, internal upvotes and escalation on a triage card, run
// against the actual app: staff discuss a report, customer demand does not
// move, and the attorney gets none of it.

const NOTE = "Zebra-note: same root cause as the ingestion timeout.";
const REPLY = "Quokka-reply: agreed, I will look this week.";
const REASON = "Walrus-reason: the firm's trial ends on Friday.";
const REFUSAL = "In Stride is for triage and product staff.";

interface InboxRow {
  reference: string;
  escalated: boolean;
}

async function inboxRows(page: Page): Promise<InboxRow[]> {
  const response = await page.request.get("/api/inbox/reports");
  expect(response.status()).toBe(200);
  return ((await response.json()) as { reports: InboxRow[] }).reports;
}

/**
 * The Inbox's customer data as the server gives it: every report, in order.
 * The staff-only escalation flag is left out; it is checked by itself.
 */
async function inboxData(page: Page): Promise<string> {
  return JSON.stringify((await inboxRows(page)).map((row) => ({ ...row, escalated: null })));
}

const urgentCue = (page: Page) => page.locator(".rows .pill.confirmed");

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
  await page.getByTestId("inbox-report").filter({ hasText: reference }).locator(".subject").click();

  const internal = page.getByTestId("internal");
  const tally = internal.getByRole("button", { name: /^Upvote / });
  await expect(tally).toHaveText("0");
  await expect(internal.getByTestId("internal-thread")).toHaveCount(0);
  await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");

  // Staff support is a toggle, independent of the customer data.
  for (const pressed of [true, false, true]) {
    await tally.click();
    await expect(tally).toHaveText(pressed ? "1" : "0");
    await expect(tally).toHaveAttribute("aria-pressed", String(pressed));
  }
  await internal.getByRole("button", { name: "supporter", exact: true }).click();
  await expect(internal.getByTestId("internal-upvote-voters")).toContainText("Tomas Reyes");

  await internal.getByLabel("Private note").fill(NOTE);
  await internal.getByRole("button", { name: "Add note" }).click();
  const thread = internal.getByTestId("internal-thread").getByRole("listitem");
  await expect(thread).toHaveCount(1);
  await expect(thread.first()).toContainText("Tomas Reyes");
  await expect(thread.first()).toContainText(NOTE);

  await internal.getByRole("button", { name: "Request urgent review" }).click();
  const escalation = internal.getByTestId("internal-escalation");
  await expect(escalation).toContainText("Requested by Tomas Reyes");
  await escalation.locator("summary").click();
  await expect(internal.getByTestId("internal-escalation-reason")).toHaveText("Marked urgent by staff");
  await expect(internal.getByRole("button", { name: "Clear urgency" })).toBeVisible();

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
  await expect(tally).toHaveText("1");
  await expect(internal.getByTestId("internal-escalation-reason")).toHaveText("Marked urgent by staff");
  await expect(internal.getByRole("button", { name: "Request urgent review" })).toHaveCount(0);
  await expect(thread.first()).toContainText(NOTE);
  await internal.getByLabel("Private note").fill(REPLY);
  await internal.getByRole("button", { name: "Add note" }).click();
  await expect(thread).toHaveCount(2);
  await expect(thread.nth(1)).toContainText("Ingrid Solberg");
  await expect(thread.nth(1)).toContainText(REPLY);
  await tally.click();
  await expect(tally).toHaveText("2");

  // It is all saved: a reload shows the same card.
  await page.reload();
  await expect(tally).toHaveText("2");
  await expect(thread).toHaveCount(2);
  await expect(tally).toHaveAttribute("aria-pressed", "true");
  expect(await inboxData(page)).toBe(dataBefore);

  // Back as the attorney: no page, no data, and no way to add to any of it.
  await actAs(page, "Attorney");
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByText(REFUSAL)).toBeVisible();
  await expect(page.getByTestId("internal")).toHaveCount(0);
  for (const word of [NOTE, REPLY, REASON]) await expect(page.getByText(word)).toHaveCount(0);

  const base = `/api/inbox/reports/${reference}`;
  const refused = [
    await page.request.post("/api/staff", { data: { type: "note", key: `report:${reference}`, body: "Private" } }),
    await page.request.post("/api/staff", { data: { type: "urgency", key: `report:${reference}`, urgent: false } }),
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
  await expect(tally).toHaveText("2");
  await expect(thread).toHaveCount(2);
});

test("the product owner sees which report was escalated from the Inbox list, and only that", async ({
  page,
}) => {
  // Three reports from the attorney; the triager will escalate the middle one.
  await enterEsquire(page);
  const references: string[] = [];
  for (const rating of ["fine", "not_good", "great"]) {
    const sent = await page.request.post("/api/reports", {
      data: { submissionKey: crypto.randomUUID(), rating, conversationId: crypto.randomUUID() },
    });
    expect(sent.status()).toBe(201);
    references.push(((await sent.json()) as { report: { reference: string } }).report.reference);
  }
  const escalated = references[1] as string;

  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox$/);
  const orderBefore = await inboxReferences(page);
  const dataBefore = await inboxData(page);
  const alreadyFlagged = await urgentCue(page).count();
  const row = page.getByTestId("inbox-report").filter({ hasText: escalated });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".pill.confirmed")).toHaveCount(0);

  // Reasons supplied through the staff API are private to an opened report.
  const action = await page.request.post("/api/staff", {
    data: { type: "urgency", key: `report:${escalated}`, urgent: true, reason: REASON },
  });
  expect(action.ok()).toBe(true);
  await page.goto(`/inbox/${escalated}`);
  await page.getByTestId("internal-escalation").locator("summary").click();
  await expect(page.getByTestId("internal-escalation-reason")).toHaveText(REASON);

  // The product owner opens the Inbox and opens no report.
  await actAs(page, "Product owner");
  await page.goto("/inbox");
  await expect(row.locator(".pill.confirmed")).toHaveText("Urgent");
  await expect(row.locator(".pill.confirmed")).toBeVisible();
  await expect(urgentCue(page)).toHaveCount(alreadyFlagged + 1);
  for (const quiet of [references[0], references[2]] as string[]) {
    await expect(
      page.getByTestId("inbox-report").filter({ hasText: quiet }).locator(".pill.confirmed"),
    ).toHaveCount(0);
  }
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "e2e/.results/qa-inbox-urgent.png" });

  // Why it was escalated, and by whom, is on the private triage card only.
  await expect(page.getByText(REASON)).toHaveCount(0);
  expect(await page.content()).not.toMatch(/Walrus|trial ends on Friday/);
  // The persona switcher names every persona, so who asked is checked on the row.
  await expect(row).not.toContainText("Tomas Reyes");
  const rows = await inboxRows(page);
  expect(rows.filter((r) => references.includes(r.reference) && r.escalated)).toEqual([
    expect.objectContaining({ reference: escalated }),
  ]);
  expect(JSON.stringify(rows)).not.toMatch(/Walrus|trial ends|reason|requestedBy|Tomas Reyes/);

  // The cue marks the row; it does not move it or change what it says.
  expect(await inboxReferences(page)).toEqual(orderBefore);
  expect(await inboxData(page)).toBe(dataBefore);

  // The triager sees the same cue. The attorney sees no Inbox at all.
  await actAs(page, "Triager");
  await page.goto("/inbox");
  await expect(row.locator(".pill.confirmed")).toBeVisible();
  await actAs(page, "Attorney");
  await page.goto("/inbox");
  await expect(page.getByText(REFUSAL)).toBeVisible();
  await expect(urgentCue(page)).toHaveCount(0);
  await expect(page.getByText("Urgent review")).toHaveCount(0);
  const refused = await page.request.get("/api/inbox/reports");
  expect(refused.status()).toBe(403);
  expect(await refused.text()).not.toMatch(/escalat|urgent|Walrus/i);
});
