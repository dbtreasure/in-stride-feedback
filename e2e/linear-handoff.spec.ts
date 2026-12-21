import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, fakeLinearState, queryDatabase, scriptLinear } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// The Linear handoff, run against the actual app with the fake Linear: no
// call leaves this machine. A staff member of either role selects staged work
// items, edits a draft, confirms, meets a forced failure, retries, and ends
// with exactly one issue per work item; the identifiers are direct links in
// the confirmation and on the board. The data is disposable.

const HEADINGS = "Word loses heading styles";
const BLOCKED = "Word export never produces a file";
const MISSED = { reference: "ESQ-HAND0001", attorney: 1, firm: 1 };
const MISSED_COMMENT = "I didn’t realize two files were skipped until I checked the results myself.";
const SECRET_REASON = "Quasar-reason: the omitted amendment may change the delivery deadline.";
const SECRET_NOTE = "Zephyr-note: sales says this account may churn.";
const words = WORD_REPORTS.map((report) => report.reference);

const id = (prefix: string, n: number) => `${prefix}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The reports of other checks that this one archived to have the board to itself. */
const archivedHere: string[] = [];

test.afterAll(async () => {
  await queryDatabase("update reports set archived_at = null where reference = any($1)", [archivedHere]);
});

/**
 * Starts from the reports as they arrive, each a card of its own, and a
 * Linear that holds nothing. Every other report is archived for the length of
 * this file, so the board holds exactly the twelve written here.
 */
async function resetBoard(): Promise<void> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query("delete from linear_drafts");
    await client.query("delete from work_item_placements");
    await client.query("delete from work_item_rankings");
    await client.query("delete from report_groupings");
    await client.query("delete from group_proposals");
    await client.query("delete from feedback_groups");
    for (const table of ["escalations", "internal_upvotes", "internal_comments"]) {
      await client.query(
        `delete from ${table} where report_id in (select id from reports where reference like 'ESQ-HAND%' or reference like 'ESQ-W0RD%')`,
      );
    }
    await seedWordReports(client, {});
    await client.query(
      `insert into reports
         (reference, submission_key, source, attorney_id, firm_id, rating,
          comment, comment_source, commented_at)
       values ($1, $2, 'form', $3, $4, 'terrible', $5, 'accepted', now())
       on conflict do nothing`,
      [MISSED.reference, `e2e-linear-${MISSED.reference}`, id("a", MISSED.attorney), id("f", MISSED.firm), MISSED_COMMENT],
    );
    await client.query(
      `update reports set archived_at = null, potential_urgency = false, urgency_reviewed = false
        where reference like 'ESQ-HAND%' or reference like 'ESQ-W0RD%'`,
    );
    const hidden = await client.query<{ reference: string }>(
      `update reports set archived_at = now()
        where archived_at is null and reference not like 'ESQ-HAND%' and reference not like 'ESQ-W0RD%'
        returning reference`,
    );
    archivedHere.push(...hidden.rows.map((row) => row.reference));
  } finally {
    await client.end();
  }
}

const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const item = (page: Page, key: string) => page.locator(`[data-testid="work-item"][data-key="${key}"]`);
const selection = (page: Page) => page.getByTestId("handoff-dialog");
const drafts = (page: Page) => page.getByTestId("handoff-drafts");
const move = (page: Page, key: string, to: string) =>
  item(page, key).dragTo(lane(page, to));
const draftRows = () =>
  queryDatabase<{ status: string; title: string; attempts: number }>(
    "select status, title, attempts from linear_drafts order by created_at, title",
  );

/**
 * The screen as it stands, at the two widths, light and dark, kept with the
 * run's results for comparison with the approved design. Neither the page nor
 * an open dialog runs off the side of the screen.
 */
async function capture(page: Page, name: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const open = page.locator("dialog[open]");
      if ((await open.count()) > 0) {
        expect(await open.first().evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      }
      await page.screenshot({ path: `e2e/.results/linear-screens/actual-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("Close and Escape leave the whole Linear handoff, while Back only returns to selection", async ({ page }) => {
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });
  await actAs(page, "Product owner");
  const key = `report:${MISSED.reference}`;
  expect((await page.request.post("/api/kanban/placements", { data: { item: key, lane: "to_do" } })).status()).toBe(200);
  await page.goto("/kanban");
  const cardAction = item(page, key).getByTestId("create-issue");
  const openDraft = selection(page).getByRole("button", { name: "Review 1 draft →" });
  const bareBoard = async () => {
    await expect(selection(page)).toHaveCount(0);
    await expect(drafts(page)).toHaveCount(0);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(cardAction).toBeVisible();
  };

  for (const action of ["Close", "Escape"] as const) {
    await page.getByTestId("create-issues").click();
    await expect(selection(page)).toBeVisible();
    if (action === "Close") await selection(page).getByRole("button", { name: "Close" }).click();
    else await page.keyboard.press("Escape");
    await bareBoard();

    await cardAction.click();
    await openDraft.click();
    const title = drafts(page).getByLabel("Issue title");
    await expect(title).toBeVisible();
    if (action === "Close") {
      await title.fill("Retain edited title");
      await drafts(page).getByRole("button", { name: "Close" }).click();
    } else {
      await expect(title).toHaveValue("Retain edited title");
      await title.fill("Retain edits on Escape");
      await page.keyboard.press("Escape");
    }
    await bareBoard();
  }
  await cardAction.click();
  await openDraft.click();
  await expect(drafts(page).getByLabel("Issue title")).toHaveValue("Retain edits on Escape");
  await drafts(page).getByRole("button", { name: "Back to selection" }).click();
  await expect(selection(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await bareBoard();
  expect((await fakeLinearState(page)).received).toEqual([]);
  expect(await draftRows()).toEqual([{ status: "draft", title: "Retain edits on Escape", attempts: 0 }]);
});

test("staff hand staged work items to Linear: select, edit, confirm, a forced failure, a retry, one issue each", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });

  // A triager groups the Word reports and leaves internal material on one of them and on the single report.
  await actAs(page, "Triager");
  const grouping = (reference: string, data: object) =>
    page.request.post(`/api/inbox/reports/${reference}/grouping`, { data });
  expect((await grouping(words[0] as string, { newGroupTitle: HEADINGS })).status()).toBe(200);
  expect((await grouping(words[9] as string, { newGroupTitle: BLOCKED })).status()).toBe(200);
  const groupIds = Object.fromEntries(
    (await queryDatabase<{ id: string; title: string }>("select id, title from feedback_groups")).map((row) => [
      row.title,
      row.id,
    ]),
  );
  for (const reference of words.slice(1, 9)) {
    expect((await grouping(reference, { groupId: groupIds[HEADINGS] })).status()).toBe(200);
  }
  expect((await grouping(words[10] as string, { groupId: groupIds[BLOCKED] })).status()).toBe(200);
  const headings = `group:${groupIds[HEADINGS]}`;
  const blocked = `group:${groupIds[BLOCKED]}`;
  const missed = `report:${MISSED.reference}`;
  for (const reference of [MISSED.reference, words[9] as string]) {
    expect(
      (await page.request.post(`/api/inbox/reports/${reference}/escalation`, { data: { reason: SECRET_REASON } })).status(),
    ).toBeLessThan(300);
    expect(
      (await page.request.post(`/api/inbox/reports/${reference}/internal-comments`, { data: { body: SECRET_NOTE } })).status(),
    ).toBeLessThan(300);
    expect((await page.request.put(`/api/inbox/reports/${reference}/upvote`)).status()).toBeLessThan(300);
  }

  // An attorney can draft, save or create nothing.
  const draftBody = { drafts: [{ id: id("d", 1), title: "x", description: "", priority: 0 }] };
  await actAs(page, "Attorney");
  expect((await page.request.post("/api/kanban/handoff/drafts", { data: { items: [missed] } })).status()).toBe(403);
  expect((await page.request.put("/api/kanban/handoff/drafts", { data: draftBody })).status()).toBe(403);
  expect((await page.request.post("/api/kanban/handoff/confirm", { data: draftBody })).status()).toBe(403);
  expect(await draftRows()).toEqual([]);

  // Manual placements need no review before the Linear handoff.
  await actAs(page, "Product owner");
  await page.goto("/kanban");
  await expect(page.getByTestId("kanban")).toBeVisible();
  await expect(page.getByTestId("review-button")).toBeDisabled();
  // Declining saves at once and stages nothing.
  await move(page, headings, "Declined");
  await expect(lane(page, "Declined").locator(`[data-key="${headings}"]`)).toBeVisible();
  await expect(page.getByTestId("review-button")).toBeDisabled();
  await move(page, blocked, "Backlog");
  await expect(lane(page, "Backlog").locator(`[data-key="${blocked}"]`).getByTestId("create-issue")).toHaveCount(1);
  await move(page, missed, "To do");
  await expect(lane(page, "To do").locator(`[data-key="${missed}"]`).getByTestId("create-issue")).toHaveCount(1);

  await expect(page.getByTestId("review-button")).toBeHidden();
  await expect(page.getByTestId("create-issues")).toHaveText("Create Linear issues… (2)");
  await page.getByTestId("create-issues").click();
  await expect(selection(page).getByRole("button", { name: "Back to board" })).toHaveCount(0);
  await expect(selection(page).getByRole("heading", { name: "Create Linear issues" })).toBeVisible();
  await expect(selection(page)).toContainText("Nothing is sent to Linear until you confirm.");
  await expect(selection(page).locator(`[data-key="${blocked}"]`)).toContainText(
    "New Linear issue · Backlog · Feedback group · 2 reports",
  );
  await expect(selection(page).locator(`[data-key="${missed}"]`)).toContainText("New Linear issue · To do · Single report");
  await expect(selection(page)).not.toContainText(HEADINGS);
  // Deselecting changes the count; nothing can be created from an empty selection.
  await selection(page).locator(`[data-key="${missed}"]`).getByRole("checkbox").uncheck();
  await expect(selection(page).getByRole("button", { name: "Review 1 draft →" })).toBeVisible();
  await selection(page).locator(`[data-key="${blocked}"]`).getByRole("checkbox").uncheck();
  await expect(selection(page).getByRole("button", { name: "No issues selected" })).toBeDisabled();
  for (const key of [missed, blocked]) await selection(page).locator(`[data-key="${key}"]`).getByRole("checkbox").check();
  await capture(page, "selection");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(selection(page).getByRole("button", { name: "Review 2 drafts →" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await draftRows()).toEqual([]);

  // Create 2 Linear issues leads to the editable drafts. Still nothing has been created.
  await selection(page).getByRole("button", { name: "Review 2 drafts →" }).click();
  await expect(drafts(page).getByRole("heading", { name: "Review drafts before creating" })).toBeVisible();
  await expect(selection(page)).toBeHidden();
  await expect(drafts(page)).toContainText("Step 2 of 2 · Core team");
  expect((await draftRows()).map((row) => row.status)).toEqual(["draft", "draft"]);
  expect(await fakeLinearState(page)).toEqual({ issues: [], received: [], calls: [] });
  // The draft is worded from customer evidence only.
  await expect(drafts(page).getByLabel("Issue title")).toHaveValue(BLOCKED);
  const blockedDescription = await drafts(page).getByLabel("Description and acceptance check (optional)").inputValue();
  expect(blockedDescription).toContain("From In Stride: a feedback group of 2 reports from 2 distinct firms.");
  expect(blockedDescription).toContain(words[9] as string);
  expect(blockedDescription).not.toMatch(/Quasar|Zephyr|upvote|urgent|escalat/i);
  await expect(drafts(page)).toContainText("Internal comments, upvotes, escalation reasons and customer names stay in In Stride.");
  await capture(page, "drafts");

  // Edit the first draft, then the second.
  await drafts(page).getByLabel("Issue title").fill("Investigate stalled Word exports");
  await drafts(page).getByLabel("Priority").selectOption({ label: "High" });
  await drafts(page).getByRole("button", { name: "Review next draft →" }).click();
  await expect(drafts(page).getByLabel("Issue title")).toHaveValue(MISSED_COMMENT);
  await drafts(page).getByLabel("Issue title").fill("Investigate skipped files and warn on partial reviews");
  await drafts(page).getByLabel("Priority").selectOption({ label: "Urgent" });
  await expect(drafts(page).getByLabel("Status")).toHaveValue("to_do");
  // An untitled draft cannot be confirmed.
  await drafts(page).getByLabel("Issue title").fill("  ");
  await expect(drafts(page).getByRole("button", { name: "Confirm & create 2 Linear issues" })).toBeDisabled();
  await drafts(page).getByLabel("Issue title").fill("Investigate skipped files and warn on partial reviews");
  await capture(page, "drafts-last");
  // On a phone the action that creates is in view, and says what it does.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drafts(page).getByRole("button", { name: "Confirm & create 2 Linear issues" })).toBeInViewport({ ratio: 1 });
  await expect(drafts(page)).not.toContainText("Until then drafts are saved in In Stride only.");
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await fakeLinearState(page)).toEqual({ issues: [], received: [], calls: [] });

  // Confirm and create, with Linear refusing the first issue: one is linked, the other stays a draft.
  await scriptLinear(page, { steps: [{ fail: true }] });
  await drafts(page).getByRole("button", { name: "Confirm & create 2 Linear issues" }).click();
  // A definite refusal says "Not created", and nothing about being unconfirmed.
  await expect(drafts(page).getByTestId("handoff-error")).toContainText("Not created. Linear refused this issue");
  await expect(drafts(page).getByTestId("handoff-error")).not.toContainText("confirm");
  await expect(drafts(page).getByRole("button", { name: /Not created$/ })).toHaveAttribute("aria-pressed", "true");
  await expect(drafts(page).getByTestId("handoff-partial")).toContainText("1 Linear issue created and linked");
  await expect(drafts(page).getByLabel("Issue title")).toHaveValue("Investigate stalled Word exports");
  await expect(drafts(page).getByLabel("Priority")).toHaveValue("2");
  let fake = await fakeLinearState(page);
  expect(fake.issues.map((issue) => issue.received.title)).toEqual(["Investigate skipped files and warn on partial reviews"]);
  expect(fake.received).toHaveLength(2);
  expect(await draftRows()).toEqual([
    { status: "rejected", title: "Investigate stalled Word exports", attempts: 1 },
    { status: "linked", title: "Investigate skipped files and warn on partial reviews", attempts: 1 },
  ]);
  // Behind the dialog, only the issue Linear returned is shown as linked.
  await expect(item(page, blocked).getByTestId("create-issue")).toHaveCount(1);
  await expect(lane(page, "To do").getByTestId("linear-mark")).toHaveCount(1);
  await expect(lane(page, "Backlog").getByTestId("linear-mark")).toHaveCount(0);
  await capture(page, "failed-draft");

  // The failed draft is still editable; the retry creates exactly one issue for it.
  await drafts(page).getByLabel("Issue title").fill("Investigate stalled Word exports (retried)");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drafts(page).getByRole("button", { name: "Retry 1 Linear issue" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await drafts(page).getByRole("button", { name: "Retry 1 Linear issue" }).click();
  await expect(drafts(page).getByTestId("handoff-confirmation")).toHaveText("2 Linear issues linked");
  fake = await fakeLinearState(page);
  expect(fake.issues).toHaveLength(2);
  expect(fake.issues.map((issue) => issue.received.title).sort()).toEqual([
    "Investigate skipped files and warn on partial reviews",
    "Investigate stalled Word exports (retried)",
  ]);
  const issueFor = (title: string) => fake.issues.find((issue) => issue.received.title.startsWith(title));
  const missedIssue = issueFor("Investigate skipped");
  const blockedIssue = issueFor("Investigate stalled");
  expect(blockedIssue?.received).toMatchObject({ priority: 2, status: "backlog" });
  expect(missedIssue?.received).toMatchObject({ priority: 1, status: "to_do" });
  // No internal material reached Linear, in the refused payload either.
  expect(JSON.stringify([fake.issues, fake.received])).not.toMatch(/Quasar|Zephyr|upvote|escalat|urgent review|churn/i);

  // The confirmation lists each issue with its identifier as a direct link to Linear.
  for (const [key, issue] of [
    [missed, missedIssue],
    [blocked, blockedIssue],
  ] as const) {
    const row = drafts(page).locator(`[data-testid="handoff-linked"][data-key="${key}"]`);
    await expect(row.getByTestId("linear-mark")).toHaveText(`${issue?.identifier} ↗`);
    await expect(row.getByTestId("linear-mark")).toHaveAttribute("href", issue?.url as string);
    await expect(row.getByTestId("linear-mark")).toHaveAttribute("target", "_blank");
    await expect(row.getByRole("link", { name: "View original feedback →" })).toBeVisible();
  }
  await capture(page, "confirmation");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drafts(page).getByTestId("handoff-confirmation")).toBeInViewport({ ratio: 1 });
  await expect(drafts(page).getByRole("button", { name: "Done" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await drafts(page).getByRole("button", { name: "Done" }).click();
  await expect(drafts(page)).toHaveCount(0);
  await expect(page.getByTestId("review-changes")).toBeHidden();
  await expect(selection(page)).toBeHidden();

  // On the board each linked card carries its identifier as a link, in the lane Linear reports.
  await expect(page.getByTestId("board-summary")).toHaveText("3 items · 12 reports");
  await expect(page.getByTestId("review-button")).toBeDisabled();
  const missedCard = lane(page, "To do").locator(`[data-key="${missed}"]`);
  const blockedCard = lane(page, "Backlog").locator(`[data-key="${blocked}"]`);
  await expect(missedCard.getByTestId("linear-mark")).toHaveAttribute("href", missedIssue?.url as string);
  await expect(blockedCard.getByTestId("linear-mark")).toHaveAttribute("href", blockedIssue?.url as string);
  // The linked card keeps its own title and figures; the identifier beside them leads to the issue as Linear holds it.
  await expect(item(page, blocked).getByTestId("work-item-title")).toHaveText(BLOCKED);
  await expect(item(page, blocked).getByTestId("work-item-demand")).toHaveText("2 reports · 2 firms");
  await expect(blockedCard.getByTestId("linear-mark")).toHaveText(`${blockedIssue?.identifier} ↗`);
  await expect(missedCard.getByTestId("linear-mark")).toHaveText(`${missedIssue?.identifier} ↗`);
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  await capture(page, "board-linked");

  // The card still leads to the full report in the Inbox, and offers no destination: it follows Linear now.
  await expect(item(page, missed).getByTestId("work-item-title")).toHaveAttribute(
    "href",
    new RegExp(`^/inbox/${MISSED.reference}`),
  );
  for (const key of [missed, blocked]) {
    await expect(item(page, key)).toHaveAttribute("draggable", "false");
    await expect(item(page, key).getByTestId("work-item-locked")).toHaveText("Follows delivery status");
    await expect(item(page, key).getByTestId("create-issue")).toHaveCount(0);
  }
  // Nothing internal is on the board either.
  await expect(page.getByTestId("kanban")).not.toContainText(/Quasar|Zephyr/);
  // A linked item cannot be moved from the board.
  expect((await page.request.post("/api/kanban/placements", { data: { item: missed, lane: "not_now" } })).status()).toBe(409);

  // Confirming a linked draft again creates nothing.
  const [linkedDraft] = await queryDatabase<{ id: string }>("select id from linear_drafts where report_id is not null");
  const again = await page.request.post("/api/kanban/handoff/confirm", {
    data: { drafts: [{ id: linkedDraft?.id, title: "Again", description: "", priority: 0 }] },
  });
  expect(again.status()).toBe(200);
  expect((await fakeLinearState(page)).received).toHaveLength(3);

  // A timeout that actually succeeded: no link is claimed, and the retry finds the issue instead of creating one.
  expect((await page.request.post("/api/kanban/placements", { data: { item: headings, lane: "to_do" } })).status()).toBe(200);
  await page.reload();
  await page.getByTestId("create-issues").click();
  await selection(page).getByRole("button", { name: "Review 1 draft →" }).click();
  await drafts(page).getByLabel("Issue title").fill("Preserve Word headings");
  await drafts(page).getByLabel("Priority").selectOption({ label: "Low" });
  await scriptLinear(page, { steps: [{ timeoutAfterSuccess: true }] });
  await drafts(page).getByRole("button", { name: "Confirm & create 1 Linear issue" }).click();
  // The outcome is unknown, and the app says so: not "Not created".
  const unclear = drafts(page).getByTestId("handoff-error");
  await expect(unclear).toContainText("Could not confirm whether this issue was created.");
  await expect(unclear).toContainText("Retry checks Linear first");
  await expect(unclear).not.toContainText("Not created");
  await expect(drafts(page)).not.toContainText("Not created");
  await expect(drafts(page).getByRole("button", { name: /Unconfirmed$/ })).toBeVisible();
  expect((await queryDatabase<{ status: string }>("select status from linear_drafts where title = 'Preserve Word headings'"))[0]?.status).toBe("unconfirmed");
  expect((await fakeLinearState(page)).issues).toHaveLength(3);
  await expect(item(page, headings).getByTestId("create-issue")).toHaveCount(1);
  // The consequence for edits is in that same warning, on screen with Retry, at both widths, without scrolling.
  const consequence = "If it was created, it keeps its original title and priority and your edits here will not be applied.";
  await expect(unclear).toContainText(`Retry checks Linear first, so a second issue is never made. ${consequence}`);
  const retry = drafts(page).getByRole("button", { name: "Retry 1 Linear issue" });
  await expect(retry).toHaveAttribute("aria-describedby", (await unclear.getAttribute("id")) as string);
  expect(await drafts(page).getByText(consequence).count()).toBe(1);
  expect(
    await unclear.evaluate((warning, button) => Boolean(warning.compareDocumentPosition(button as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await retry.elementHandle()),
  ).toBe(true);
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(unclear).toBeInViewport({ ratio: 1 });
    await expect(drafts(page).getByTestId("handoff-edits-warning")).toBeInViewport({ ratio: 1 });
    await expect(retry).toBeInViewport({ ratio: 1 });
  }
  await capture(page, "unconfirmed-draft");

  // The owner edits the draft and retries. Linear already holds the issue as first sent.
  await drafts(page).getByLabel("Issue title").fill("Preserve heading styles on Word export");
  await drafts(page).getByLabel("Priority").selectOption({ label: "High" });
  await expect(drafts(page).getByTestId("handoff-edits-warning")).toBeInViewport({ ratio: 1 });
  const before = await fakeLinearState(page);
  await drafts(page).getByRole("button", { name: "Retry 1 Linear issue" }).click();
  await expect(drafts(page).getByTestId("handoff-confirmation")).toHaveText("1 Linear issue linked");
  // The confirmation shows what Linear holds, and says plainly that the edits were not applied.
  await expect(drafts(page).getByTestId("handoff-linked-title")).toHaveText("Preserve Word headings");
  await expect(drafts(page).getByTestId("handoff-linked")).toContainText("To do · Low");
  await expect(drafts(page).getByTestId("handoff-unapplied")).toContainText(
    "Created earlier as “Preserve Word headings” · Low. Your later edits were not applied.",
  );
  await expect(drafts(page).getByTestId("handoff-unapplied")).toContainText(
    "Your edits, kept here: “Preserve heading styles on Word export” · High",
  );
  await capture(page, "confirmation-unapplied");
  // One issue, exactly as it was: one more lookup, no creation, no update of any kind.
  fake = await fakeLinearState(page);
  expect(fake.issues).toEqual(before.issues);
  expect(fake.issues).toHaveLength(3);
  expect(fake.received).toHaveLength(4);
  // Only lookups since (the retry's, and the board reading statuses as it reloads).
  expect(new Set(fake.calls.slice(before.calls.length))).toEqual(new Set(["findIssues"]));
  expect(fake.calls.filter((call) => call === "createIssue")).toHaveLength(4);
  expect(new Set(fake.calls)).toEqual(new Set(["createIssue", "findIssues"]));
  const headingsIssue = fake.issues.find((issue) => issue.received.title === "Preserve Word headings");
  expect(headingsIssue).toMatchObject({ title: "Preserve Word headings", priority: 4 });
  // The database holds Linear's fields, with the edits kept apart.
  expect(
    await queryDatabase(
      "select status, title, priority, unapplied_title, unapplied_priority, issue_identifier from linear_drafts where group_id = $1",
      [groupIds[HEADINGS]],
    ),
  ).toEqual([
    {
      status: "linked",
      title: "Preserve Word headings",
      priority: 4,
      unapplied_title: "Preserve heading styles on Word export",
      unapplied_priority: 2,
      issue_identifier: headingsIssue?.identifier,
    },
  ]);
  // The link to the original feedback closes the handoff and leads to the report in the Inbox.
  await drafts(page).getByRole("link", { name: "View original feedback →" }).click();
  await expect(drafts(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/inbox/${words[0]}`));
  await page.goto("/kanban");
  await expect(item(page, headings).getByTestId("linear-mark")).toHaveAttribute("href", headingsIssue?.url as string);

  // Linear's status drives the lanes when the board opens.
  await scriptLinear(page, { state: { issue: missedIssue?.identifier as string, state: "started" } });
  await scriptLinear(page, { state: { issue: blockedIssue?.identifier as string, state: "completed" } });
  await page.goto("/kanban");
  await expect(lane(page, "In progress").locator(`[data-key="${missed}"]`)).toBeVisible();
  const done = lane(page, "Done");
  await expect(done.locator(`[data-key="${blocked}"]`)).toBeVisible();
  await expect(done.getByTestId("linear-mark")).toHaveAttribute("href", blockedIssue?.url as string);
  // With Linear unavailable the board still opens, at the last status it knew.
  await scriptLinear(page, { state: { issue: missedIssue?.identifier as string, state: "completed" } });
  await scriptLinear(page, { unavailable: true });
  await page.goto("/kanban");
  await expect(lane(page, "In progress").locator(`[data-key="${missed}"]`)).toBeVisible();
  await scriptLinear(page, { unavailable: false });

  // A triager sees the same links and delivery lanes, with nothing left to create.
  await actAs(page, "Triager");
  await page.goto("/kanban");
  await expect(page.getByTestId("review-button")).toBeDisabled();
  await expect(page.getByTestId("create-issue")).toHaveCount(0);
  // Linear is reachable again, so the status it reported meanwhile has arrived.
  await expect(lane(page, "Done").locator(`[data-key="${missed}"]`)).toBeVisible();
  await expect(lane(page, "To do").locator(`[data-key="${headings}"]`).getByTestId("linear-mark")).toHaveAttribute(
    "href",
    headingsIssue?.url as string,
  );
  await capture(page, "triager-linked");
});

test("a work item the board's filter hides is named and marked before any draft, and creates nothing once deselected", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });

  await actAs(page, "Triager");
  const grouping = (reference: string, data: object) =>
    page.request.post(`/api/inbox/reports/${reference}/grouping`, { data });
  expect((await grouping(words[9] as string, { newGroupTitle: BLOCKED })).status()).toBe(200);
  const [group] = await queryDatabase<{ id: string }>("select id from feedback_groups");
  expect((await grouping(words[10] as string, { groupId: group?.id })).status()).toBe(200);
  expect(
    (await page.request.post(`/api/inbox/reports/${MISSED.reference}/escalation`, { data: { reason: SECRET_REASON } })).status(),
  ).toBeLessThan(300);
  const blocked = `group:${group?.id}`;
  const missed = `report:${MISSED.reference}`;

  await actAs(page, "Product owner");
  for (const key of [blocked, missed]) {
    expect((await page.request.post("/api/kanban/placements", { data: { item: key, lane: "to_do" } })).status()).toBe(200);
  }
  // Simulate a pre-upgrade placement. It remains available without a separate save.
  await queryDatabase(
    "update work_item_placements set saved_lane = null, draft_lane = 'to_do' where report_id is not null",
  );
  // Filtered to the group: the urgent single report is staged but not on screen.
  await page.goto(`/kanban?group=${group?.id}`);
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(item(page, missed)).toHaveCount(0);
  await expect(page.getByTestId("create-issues")).toHaveText("Create Linear issues… (2)");
  await page.getByTestId("create-issues").click();

  // Every item is named; the hidden one is marked and counted, and keeps its urgent cue without its reason.
  await expect(selection(page).locator(`[data-key="${blocked}"]`)).toContainText(BLOCKED);
  await expect(selection(page).locator(`[data-key="${blocked}"]`).getByTestId("handoff-outside")).toHaveCount(0);
  const hidden = selection(page).locator(`[data-key="${missed}"]`);
  // The row names it by its short board title; the draft above held the whole sentence.
  await expect(hidden).toContainText("I didn’t realize two files were skipped until I checked the…");
  await expect(hidden.getByTestId("handoff-outside")).toHaveText("Outside the current filter · not shown on the board");
  await expect(hidden.getByTestId("handoff-urgent")).toHaveText("Urgent review");
  await expect(selection(page)).not.toContainText("Quasar");
  await expect(selection(page).getByTestId("handoff-count")).toHaveText("2 issues · 1 outside the current filter");
  await expect(selection(page).getByRole("button", { name: "Review 2 drafts →" })).toBeVisible();
  await capture(page, "selection-outside-filter");
  expect(await draftRows()).toEqual([]);

  // Deselected, it is not drafted and not created.
  await hidden.getByRole("checkbox").uncheck();
  await expect(selection(page).getByTestId("handoff-count")).toHaveText("1 issue · none outside the current filter");
  await selection(page).getByRole("button", { name: "Review 1 draft →" }).click();
  await expect(drafts(page).getByRole("button", { name: "Confirm & create 1 Linear issue" })).toBeVisible();
  expect((await draftRows()).map((row) => row.title)).toEqual([BLOCKED]);
  await drafts(page).getByRole("button", { name: "Confirm & create 1 Linear issue" }).click();
  await expect(drafts(page).getByTestId("handoff-confirmation")).toHaveText("1 Linear issue linked");
  const fake = await fakeLinearState(page);
  expect(fake.received.map((payload) => payload.title)).toEqual([BLOCKED]);
  expect(fake.issues).toHaveLength(1);
  expect(JSON.stringify(fake)).not.toMatch(/Quasar|urgent/i);
  expect(await draftRows()).toEqual([{ status: "linked", title: BLOCKED, attempts: 1 }]);
  await drafts(page).getByRole("button", { name: "Done" }).click();

  // The hidden item is exactly where the owner left it: staged, undrafted, unlinked.
  await page.goto("/kanban");
  await expect(item(page, missed).getByTestId("create-issue")).toHaveCount(1);
  await expect(lane(page, "To do").getByTestId("linear-mark")).toHaveCount(1);
  await expect(page.getByTestId("review-button")).toBeHidden();
  await expect(item(page, missed).getByTestId("work-item-origin")).toHaveCount(0);
  await item(page, missed).getByTestId("create-issue").click();
  await expect(selection(page).locator(`[data-key="${missed}"]`)).toContainText("New Linear issue · To do");
  await selection(page).getByRole("button", { name: "Close" }).click();
  // The server drafts only what is submitted, and refuses what is not an eligible work item.
  const refused = await page.request.post("/api/kanban/handoff/drafts", { data: { items: [blocked, "report:ESQ-00000000"] } });
  expect(((await refused.json()) as { refused: unknown[] }).refused).toEqual([{ key: "report:ESQ-00000000", reason: "not_found" }]);
  expect(await draftRows()).toHaveLength(1);
});

test("on a phone, three drafts with long titles each show a whole, tappable tab", async ({ page }) => {
  test.setTimeout(120_000);
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });
  const titles = [
    "Word export never produces a file when the matter has more than forty exhibits attached",
    "Citation links disappear from the exported document after the second round of review",
    "Two files were skipped without any warning until the results were checked by hand",
  ];

  await actAs(page, "Triager");
  const sources = [words[9] as string, words[10] as string, MISSED.reference];
  for (const [index, reference] of sources.entries()) {
    const made = await page.request.post(`/api/inbox/reports/${reference}/grouping`, {
      data: { newGroupTitle: titles[index] },
    });
    expect(made.status()).toBe(200);
  }
  const groups = await queryDatabase<{ id: string; title: string }>("select id, title from feedback_groups");
  const keys = titles.map((title) => `group:${groups.find((group) => group.title === title)?.id}`);

  await actAs(page, "Product owner");
  for (const key of keys) {
    expect((await page.request.post("/api/kanban/placements", { data: { item: key, lane: "backlog" } })).status()).toBe(200);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/kanban");
  await page.getByTestId("create-issues").click();
  await selection(page).getByRole("button", { name: "Review 3 drafts →" }).click();

  const tabs = drafts(page).getByTestId("handoff-tab");
  await expect(tabs).toHaveCount(3);
  for (const [index, title] of titles.entries()) {
    const tab = tabs.filter({ hasText: title });
    // The whole title, not cut short and not clipped, in a target big enough to tap.
    await expect(tab).toHaveText(`${index + 1} · ${title}`);
    const fit = await tab.evaluate((element) => {
      const dialog = element.closest("dialog") as HTMLElement;
      const box = element.getBoundingClientRect();
      const frame = dialog.getBoundingClientRect();
      return {
        clipped: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
        inside: box.left >= frame.left && box.right <= frame.right,
        height: box.height,
        overflow: getComputedStyle(element).textOverflow,
      };
    });
    expect(fit).toMatchObject({ clipped: false, inside: true, overflow: "clip" });
    expect(fit.height).toBeGreaterThanOrEqual(44);
  }
  // Choosing the last tab shows its draft, and the action that creates is still on screen.
  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(drafts(page).getByLabel("Issue title")).toHaveValue(titles[2] as string);
  await expect(drafts(page).getByRole("button", { name: "Confirm & create 3 Linear issues" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "e2e/.results/linear-screens/actual-drafts-three-long-390-light.png" });
  expect((await fakeLinearState(page)).issues).toEqual([]);
});

test("a work item saved internally by a profile gets its Linear issue from its card, without moving, from either staff role", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });

  await actAs(page, "Triager");
  const grouping = (reference: string, data: object) =>
    page.request.post(`/api/inbox/reports/${reference}/grouping`, { data });
  expect((await grouping(words[9] as string, { newGroupTitle: BLOCKED })).status()).toBe(200);
  const [group] = await queryDatabase<{ id: string }>("select id from feedback_groups");
  expect((await grouping(words[10] as string, { groupId: group?.id })).status()).toBe(200);
  // The other Word reports are archived, which takes them off the board: four reports remain, in three cards.
  await queryDatabase("update reports set archived_at = now() where reference = any($1)", [words.slice(1, 9)]);

  // The product owner previews Customer reach and saves it internally; one item is declined by hand.
  await actAs(page, "Product owner");
  expect(
    (await page.request.post("/api/kanban/placements", { data: { item: `report:${words[0]}`, lane: "not_now" } })).status(),
  ).toBe(200);
  await page.goto("/kanban");
  await expect(page.getByTestId("create-issues")).toBeHidden();
  await page.getByTestId("profiles-button").click();
  await page.getByTestId("profiles-menu").getByRole("button", { name: /Customer reach/ }).click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("review-changes").getByRole("button", { name: "Apply 2 changes" }).click();
  await expect(page.getByTestId("board-notice")).toContainText("2 changes applied to the board");
  expect((await fakeLinearState(page)).calls).toEqual([]);
  await page.reload();

  // Saved, with nothing pending: Review changes has nothing, yet each saved Backlog or To do card offers its issue.
  await expect(page.getByTestId("review-button")).toBeDisabled();
  const toDo = lane(page, "To do");
  await expect(toDo.getByTestId("work-item")).toHaveCount(1);
  const key = (await toDo.getByTestId("work-item").getAttribute("data-key")) as string;
  await expect(toDo.getByTestId("create-issue")).toHaveText("Create Linear issue…");
  await expect(page.getByTestId("create-issue")).toHaveCount(2);
  await expect(page.getByTestId("create-issues")).toHaveText("Create Linear issues… (2)");
  // Not for a declined item.
  await expect(lane(page, "Declined").getByTestId("work-item")).toHaveCount(1);
  await expect(lane(page, "Declined").getByTestId("create-issue")).toHaveCount(0);
  await capture(page, "board-saved-create");
  const rows = () =>
    queryDatabase(
      `select 'placement' as kind, id::text, saved_lane::text, draft_lane::text, updated_at::text as at from work_item_placements
       union all select 'ranking', id::text, profile, position::text, applied_at::text from work_item_rankings order by 1, 2`,
    );
  const before = await rows();
  expect(before).toHaveLength(5);
  const others = () =>
    page
      .locator(`[data-testid="work-item"]:not([data-key="${key}"])`)
      .evaluateAll((cards) => cards.map((card) => [card.getAttribute("data-key"), card.closest("section")?.getAttribute("aria-label"), card.textContent]));
  const otherCards = await others();

  // The same selection, drafts and explicit confirmation. Nothing exists in Linear before "Confirm & create".
  await toDo.getByTestId("create-issue").click();
  await expect(selection(page).locator("[data-key]")).toHaveCount(1);
  await expect(selection(page).locator(`[data-key="${key}"]`)).toContainText("New Linear issue · To do");
  await selection(page).getByRole("button", { name: "Review 1 draft →" }).click();
  await expect(drafts(page).getByRole("button", { name: "Confirm & create 1 Linear issue" })).toBeVisible();
  expect(await fakeLinearState(page)).toEqual({ issues: [], received: [], calls: [] });
  expect(await rows()).toEqual(before);
  await drafts(page).getByRole("button", { name: "Confirm & create 1 Linear issue" }).click();
  await expect(drafts(page).getByTestId("handoff-confirmation")).toHaveText("1 Linear issue linked");
  let fake = await fakeLinearState(page);
  expect(fake.issues).toHaveLength(1);
  expect(fake.received).toHaveLength(1);
  await drafts(page).getByRole("button", { name: "Done" }).click();

  // Linked, with its identifier as a link, in the lane it was saved in. Nothing else moved or was rewritten.
  await expect(toDo.locator(`[data-key="${key}"]`)).toBeVisible();
  await expect(toDo.getByTestId("linear-mark")).toHaveAttribute("href", fake.issues[0]?.url as string);
  await expect(toDo.getByTestId("linear-mark")).toContainText(fake.issues[0]?.identifier as string);
  expect(await rows()).toEqual(before);
  expect(await others()).toEqual(otherCards);
  // The action is gone for the linked item; the other saved item still has it.
  await expect(toDo.getByTestId("create-issue")).toHaveCount(0);
  await expect(lane(page, "Backlog").getByTestId("create-issue")).toHaveCount(1);
  await expect(page.getByTestId("create-issue")).toHaveCount(1);
  await expect(page.getByTestId("create-issues")).toHaveText("Create Linear issue…");

  // Repeating the request for the linked item creates nothing.
  const again = await page.request.post("/api/kanban/handoff/drafts", { data: { items: [key] } });
  const [linkedDraft] = ((await again.json()) as { drafts: { id: string; status: string }[] }).drafts;
  expect(linkedDraft?.status).toBe("linked");
  const repeated = await page.request.post("/api/kanban/handoff/confirm", {
    data: { drafts: [{ id: linkedDraft?.id, title: "A second one", description: "", priority: 0 }] },
  });
  expect(repeated.status()).toBe(200);
  fake = await fakeLinearState(page);
  expect(fake.issues).toHaveLength(1);
  expect(fake.received).toHaveLength(1);
  expect(await queryDatabase("select count(*)::int as n from linear_drafts")).toEqual([{ n: 1 }]);

  // A triager is offered the same: the one saved item without an issue, and the linked one as a link.
  await actAs(page, "Triager");
  await page.goto("/kanban");
  await expect(page.getByTestId("kanban")).toBeVisible();
  await expect(lane(page, "To do").getByTestId("linear-mark")).toHaveCount(1);
  await expect(page.getByTestId("create-issue")).toHaveCount(1);
  await expect(page.getByTestId("create-issues")).toHaveText("Create Linear issue…");
  // And creates the remaining issue from its card. Linear holds two issues, one per work item.
  await lane(page, "Backlog").getByTestId("create-issue").click();
  await selection(page).getByRole("button", { name: "Review 1 draft →" }).click();
  await drafts(page).getByRole("button", { name: "Confirm & create 1 Linear issue" }).click();
  await expect(drafts(page).getByTestId("handoff-confirmation")).toHaveText("1 Linear issue linked");
  await drafts(page).getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("create-issue")).toHaveCount(0);
  await expect(lane(page, "Backlog").getByTestId("linear-mark")).toHaveCount(1);
  fake = await fakeLinearState(page);
  expect(fake.issues).toHaveLength(2);
  expect(fake.received).toHaveLength(2);
  expect(
    await queryDatabase("select status, count(*)::int as n from linear_drafts group by status"),
  ).toEqual([{ status: "linked", n: 2 }]);
});

test("Linear issue properties survive Close and reach Linear only on confirmation", async ({ page }) => {
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });
  await actAs(page, "Product owner");
  const key = `report:${MISSED.reference}`;
  expect((await page.request.post("/api/kanban/placements", { data: { item: key, lane: "to_do" } })).status()).toBe(200);
  await page.goto("/kanban");

  const dialog = drafts(page);
  const field = (name: string) => dialog.getByRole("combobox", { name, exact: true });
  const select = (name: string, label: string) => field(name).selectOption({ label });
  const advanced = dialog.getByText("Scheduling, estimates, relations and subscribers");
  const open = async () => {
    await item(page, key).getByTestId("create-issue").click();
    await selection(page).getByRole("button", { name: "Review 1 draft →" }).click();
    await expect(field("Assignee")).toBeEnabled();
  };
  await open();
  await expect(dialog).not.toContainText("Creates 1 Linear issue in Linear");
  await expect(dialog).not.toContainText("Until then drafts are saved");
  await expect(field("Team")).toHaveValue("Core");
  await expect(field("Team")).toBeDisabled();
  await select("Assignee", "Alex Morgan");
  await dialog.getByText("Choose labels").click();
  await dialog.getByRole("checkbox", { name: "Bug" }).check();
  await dialog.getByRole("checkbox", { name: "Improvement" }).check();
  await dialog.getByText("Bug, Improvement").click();
  await expect(field("Estimate")).toBeHidden();
  await advanced.click();
  await select("Cycle", "Cycle 12");
  await expect(field("Status")).toHaveValue("to_do");
  await select("Status", "Backlog");
  await expect(field("Cycle")).toHaveValue("");
  await select("Cycle", "Cycle 12");
  await expect(field("Status")).toHaveValue("to_do");
  await select("Estimate", "5");
  await dialog.getByLabel("Due date").fill("2030-02-14");
  await select("Milestone", "Beta");
  await select("Project", "No project");
  await expect(field("Milestone")).toBeDisabled();
  await expect(field("Milestone")).toHaveValue("");
  await select("Project", "in-stride-feedback");
  await select("Milestone", "Launch");
  await select("Parent issue", "CORE-139 Improve onboarding");
  await select("Relation", "Blocked by");
  await select("Related issue", "CORE-140 Review feedback");
  await dialog.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport({ ratio: 1 });
  await dialog.getByText("Choose subscribers").click();
  await dialog.getByRole("checkbox", { name: "Sam Rivera" }).check();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await fakeLinearState(page)).received).toEqual([]);

  await page.reload();
  await open();
  await expect(field("Assignee").locator("option:checked")).toHaveText("Alex Morgan");
  await expect(dialog.getByText("Bug, Improvement")).toBeVisible();
  await advanced.click();
  await expect(field("Milestone").locator("option:checked")).toHaveText("Launch");
  await expect(field("Estimate")).toHaveValue("5");
  await expect(dialog.getByLabel("Due date")).toHaveValue("2030-02-14");
  await expect(dialog.locator("summary").filter({ hasText: "Sam Rivera" })).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm & create 1 Linear issue" }).click();
  await expect(dialog.getByTestId("handoff-confirmation")).toHaveText("1 Linear issue linked");
  expect((await fakeLinearState(page)).received).toMatchObject([{
    fields: {
      assigneeId: "10000000-0000-4000-8000-000000000001",
      labelIds: ["20000000-0000-4000-8000-000000000001", "20000000-0000-4000-8000-000000000003"],
      cycleId: "30000000-0000-4000-8000-000000000001",
      estimate: 5,
      dueDate: "2030-02-14",
      projectMilestoneId: "40000000-0000-4000-8000-000000000002",
      parentId: "50000000-0000-4000-8000-000000000001",
      relation: "blocked_by",
      relatedId: "50000000-0000-4000-8000-000000000002",
      subscriberIds: ["10000000-0000-4000-8000-000000000002"],
    },
  }]);
});
