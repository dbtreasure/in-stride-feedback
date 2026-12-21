import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, fakeLinearState, queryDatabase, scriptLinear } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// The Linear handoff, run against the actual app with the fake Linear: no
// call leaves this machine. The product owner selects staged work items,
// edits a draft, confirms, meets a forced failure, retries, and ends with
// exactly one issue per work item; the identifiers are direct links in the
// confirmation, on the board and in the report. The data is disposable.

const HEADINGS = "Word loses heading styles";
const BLOCKED = "Word export never produces a file";
const MISSED = { reference: "ESQ-HAND0001", attorney: 1, firm: 1 };
const MISSED_COMMENT = "I didn’t realize two files were skipped until I checked the results myself.";
const SECRET_REASON = "Quasar-reason: the omitted amendment may change the delivery deadline.";
const SECRET_NOTE = "Zephyr-note: sales says this account may churn.";
const words = WORD_REPORTS.map((report) => report.reference);

const id = (prefix: string, n: number) => `${prefix}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Starts from a board with nothing on it and a Linear that holds nothing. */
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
  } finally {
    await client.end();
  }
}

const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const item = (page: Page, key: string) => page.locator(`[data-testid="work-item"][data-key="${key}"]`);
const selection = (page: Page) => page.getByTestId("handoff-dialog");
const drafts = (page: Page) => page.getByTestId("handoff-drafts");
const report = (page: Page) => page.getByTestId("report-dialog");
const draftRows = () =>
  queryDatabase<{ status: string; title: string; attempts: number }>(
    "select status, title, attempts from linear_drafts order by created_at, title",
  );

/**
 * The screen as it stands, at the two widths, light and with the OS set to
 * dark, kept with the run's results for comparison with the approved design.
 * The page is light either way and never runs off the side of the screen.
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
        const colours = await open.first().evaluate((element) => ({
          surface: getComputedStyle(element).backgroundColor,
          ink: getComputedStyle(element).color,
          sideways: element.scrollWidth - element.clientWidth,
        }));
        expect(colours).toEqual({ surface: "rgb(255, 255, 255)", ink: "rgb(32, 42, 38)", sideways: 0 });
      }
      await page.screenshot({ path: `e2e/.results/linear-screens/actual-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("the product owner hands staged work items to Linear: select, edit, confirm, a forced failure, a retry, one issue each", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await resetBoard();
  await enterEsquire(page);
  await scriptLinear(page, { reset: true });

  // A triager groups the reports, lets one stand alone, and leaves internal material on it.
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
  expect((await grouping(MISSED.reference, { standAlone: true })).status()).toBe(200);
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

  // Neither a triager nor an attorney can draft, save or create anything.
  const draftBody = { drafts: [{ id: id("d", 1), title: "x", description: "", priority: 0 }] };
  for (const persona of ["Triager", "Attorney"] as const) {
    await actAs(page, persona);
    expect((await page.request.post("/api/kanban/handoff/drafts", { data: { items: [missed] } })).status()).toBe(403);
    expect((await page.request.put("/api/kanban/handoff/drafts", { data: draftBody })).status()).toBe(403);
    expect((await page.request.post("/api/kanban/handoff/confirm", { data: draftBody })).status()).toBe(403);
  }
  await actAs(page, "Triager");
  await page.goto("/kanban");
  await expect(page.getByTestId("kanban")).toBeVisible();
  await expect(page.getByTestId("review-button")).toHaveCount(0);

  // The product owner has nothing to review until something is staged.
  await actAs(page, "Product owner");
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByTestId("review-button")).toBeDisabled();
  // The first drag waits for the board to be interactive.
  await expect(async () => {
    await item(page, headings).dragTo(lane(page, "Not now"));
    await expect(lane(page, "Not now").locator(`[data-key="${headings}"]`)).toBeVisible({ timeout: 2000 });
  }).toPass();
  await expect(page.getByTestId("review-button")).toBeDisabled();
  await item(page, blocked).dragTo(lane(page, "Backlog"));
  await expect(lane(page, "Backlog").locator(`[data-key="${blocked}"]`)).toHaveAttribute("data-draft", "true");
  await item(page, missed).dragTo(lane(page, "To do"));
  await expect(lane(page, "To do").locator(`[data-key="${missed}"]`)).toHaveAttribute("data-draft", "true");

  // Review changes opens the selection: one line per staged work item, saying what it is.
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (2)");
  await page.getByTestId("review-button").click();
  // Review changes says which action stays in In Stride and which goes on to Linear.
  await expect(page.getByTestId("review-actions").getByRole("button", { name: "Save 2 changes internally" })).toBeVisible();
  await expect(page.getByTestId("handoff-start")).toHaveText("Create Linear issues (2) →");
  await page.getByTestId("handoff-start").click();
  await expect(selection(page).getByRole("heading", { name: "Create Linear issues" })).toBeVisible();
  await expect(selection(page)).toContainText("Nothing is sent to Linear until you confirm.");
  await expect(selection(page).locator(`[data-key="${blocked}"]`)).toContainText(
    "New Linear issue · Backlog · Feedback group · 2 reports",
  );
  await expect(selection(page).locator(`[data-key="${missed}"]`)).toContainText("New Linear issue · To do · Single report");
  await expect(selection(page)).not.toContainText(HEADINGS);
  // Deselecting changes the count; nothing can be created from an empty selection.
  await selection(page).locator(`[data-key="${missed}"]`).getByRole("checkbox").uncheck();
  await expect(selection(page).getByRole("button", { name: "Create 1 Linear issue →" })).toBeVisible();
  await selection(page).locator(`[data-key="${blocked}"]`).getByRole("checkbox").uncheck();
  await expect(selection(page).getByRole("button", { name: "No issues selected" })).toBeDisabled();
  for (const key of [missed, blocked]) await selection(page).locator(`[data-key="${key}"]`).getByRole("checkbox").check();
  await capture(page, "selection");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(selection(page).getByRole("button", { name: "Create 2 Linear issues →" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await draftRows()).toEqual([]);

  // Create 2 Linear issues leads to the editable drafts. Still nothing has been created.
  await selection(page).getByRole("button", { name: "Create 2 Linear issues →" }).click();
  await expect(drafts(page).getByRole("heading", { name: "Review drafts before creating" })).toBeVisible();
  await expect(selection(page)).toBeHidden();
  await expect(drafts(page)).toContainText("Step 2 of 2 · Core team");
  expect((await draftRows()).map((row) => row.status)).toEqual(["draft", "draft"]);
  expect(await fakeLinearState(page)).toEqual({ issues: [], received: [], calls: [] });
  // The draft is worded from customer evidence only.
  await expect(drafts(page).getByLabel("Issue title")).toHaveValue(BLOCKED);
  const blockedDescription = await drafts(page).getByLabel("Description (optional)").inputValue();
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
  await expect(drafts(page)).toContainText("Creates 2 Linear issues in Linear · team Core, project in-stride-feedback.");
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
  await expect(item(page, blocked)).toHaveAttribute("data-draft", "true");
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
  await expect(page.getByTestId("board-summary")).toHaveText("0 awaiting a decision · 1 saved internally · 2 linked");
  await expect(page.getByTestId("review-button")).toBeDisabled();
  const missedCard = lane(page, "To do").locator(".kb-issue-wrap", { has: item(page, missed) });
  const blockedCard = lane(page, "Backlog").locator(".kb-issue-wrap", { has: item(page, blocked) });
  await expect(missedCard.getByTestId("linear-mark")).toHaveAttribute("href", missedIssue?.url as string);
  await expect(blockedCard.getByTestId("linear-mark")).toHaveAttribute("href", blockedIssue?.url as string);
  // The linked card carries the issue's own title, as Linear holds it.
  await expect(item(page, blocked)).toContainText("Investigate stalled Word exports (retried)");
  await expect(item(page, blocked)).toContainText("High priority · 2 reports · 2 firms");
  await expect(item(page, missed)).toContainText("Urgent priority · 1 report · 1 firm");
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  await capture(page, "board-linked");

  // The card's body still opens the full report, which links to the issue too.
  await item(page, missed).click();
  await expect(report(page).getByTestId("triage-card-reference")).toHaveText(MISSED.reference);
  await expect(report(page).getByTestId("triage-card-comment")).toHaveText(MISSED_COMMENT);
  await expect(report(page)).toContainText(SECRET_REASON);
  await expect(report(page).getByTestId("linear-mark")).toHaveText(`Open in Linear · ${missedIssue?.identifier} ↗`);
  await expect(report(page).getByTestId("linear-mark")).toHaveAttribute("href", missedIssue?.url as string);
  await expect(report(page).getByTestId("report-dialog-lane")).toHaveText("To do · Urgent priority");
  await expect(report(page).getByLabel("Destination")).toHaveCount(0);
  await capture(page, "report-linked");
  await page.keyboard.press("Escape");
  await expect(report(page)).toHaveCount(0);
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
  await page.getByTestId("review-button").click();
  await page.getByTestId("handoff-start").click();
  await selection(page).getByRole("button", { name: "Create 1 Linear issue →" }).click();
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
  await expect(item(page, headings)).toHaveAttribute("data-draft", "true");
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
  // The link to the original feedback closes the handoff and opens the report over the board.
  await drafts(page).getByRole("link", { name: "View original feedback →" }).click();
  await expect(drafts(page)).toHaveCount(0);
  await expect(report(page).getByTestId("triage-card-reference")).toHaveText(words[0] as string);
  await expect(report(page).getByTestId("linear-mark")).toHaveAttribute("href", headingsIssue?.url as string);
  await expect(report(page).getByTestId("report-dialog-lane")).toHaveText("To do · Low priority");
  await expect(report(page).getByTestId("report-dialog-unapplied")).toContainText(
    "Created in Linear as “Preserve Word headings”. Your later edits were not applied: “Preserve heading styles on Word export” · High.",
  );
  await page.keyboard.press("Escape");
  await expect(item(page, headings)).toContainText("Preserve Word headings");
  await expect(item(page, headings)).toContainText("Low priority · 9 reports · 8 firms");

  // Linear's status drives the lanes when the board opens.
  await scriptLinear(page, { state: { issue: missedIssue?.identifier as string, state: "started" } });
  await scriptLinear(page, { state: { issue: blockedIssue?.identifier as string, state: "completed" } });
  await page.goto("/kanban");
  await expect(lane(page, "In progress").locator(`[data-key="${missed}"]`)).toBeVisible();
  await page.getByRole("button", { name: "Recently completed · 1" }).click();
  const done = page.getByTestId("board-completed");
  await expect(done.locator(`[data-key="${blocked}"]`)).toBeVisible();
  await expect(done.getByTestId("linear-mark")).toHaveAttribute("href", blockedIssue?.url as string);
  // With Linear unavailable the board still opens, at the last status it knew.
  await scriptLinear(page, { state: { issue: missedIssue?.identifier as string, state: "completed" } });
  await scriptLinear(page, { unavailable: true });
  await page.goto("/kanban");
  await expect(lane(page, "In progress").locator(`[data-key="${missed}"]`)).toBeVisible();
  await scriptLinear(page, { unavailable: false });

  // A triager sees the links and the delivery lanes, and still has no way to create anything.
  await actAs(page, "Triager");
  await page.goto("/kanban");
  await expect(page.getByTestId("review-button")).toHaveCount(0);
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
  expect((await grouping(MISSED.reference, { standAlone: true })).status()).toBe(200);
  expect(
    (await page.request.post(`/api/inbox/reports/${MISSED.reference}/escalation`, { data: { reason: SECRET_REASON } })).status(),
  ).toBeLessThan(300);
  const blocked = `group:${group?.id}`;
  const missed = `report:${MISSED.reference}`;

  await actAs(page, "Product owner");
  for (const key of [blocked, missed]) {
    expect((await page.request.post("/api/kanban/placements", { data: { item: key, lane: "to_do" } })).status()).toBe(200);
  }
  // Filtered to the group: the urgent single report is staged but not on screen.
  await page.goto(`/kanban?group=${group?.id}`);
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(item(page, missed)).toHaveCount(0);
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (2)");
  await page.getByTestId("review-button").click();
  // Review changes itself already marks the hidden item, before the handoff is opened.
  await expect(page.getByTestId("review-scope")).toHaveText("2 items change · 1 is outside the current filter");
  await page.getByTestId("handoff-start").click();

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
  await expect(selection(page).getByRole("button", { name: "Create 2 Linear issues →" })).toBeVisible();
  await capture(page, "selection-outside-filter");
  expect(await draftRows()).toEqual([]);

  // Deselected, it is not drafted and not created.
  await hidden.getByRole("checkbox").uncheck();
  await expect(selection(page).getByTestId("handoff-count")).toHaveText("1 issue · none outside the current filter");
  await selection(page).getByRole("button", { name: "Create 1 Linear issue →" }).click();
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
  await expect(item(page, missed)).toHaveAttribute("data-draft", "true");
  await expect(lane(page, "To do").getByTestId("linear-mark")).toHaveCount(1);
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
  await page.getByTestId("review-button").click();
  await page.getByTestId("handoff-start").click();
  await selection(page).getByRole("button", { name: "Create 3 Linear issues →" }).click();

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

test("a work item saved internally by a profile gets its Linear issue from its card, without moving", async ({ page }) => {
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
  expect((await grouping(MISSED.reference, { standAlone: true })).status()).toBe(200);
  expect((await grouping(words[0] as string, { standAlone: true })).status()).toBe(200);

  // The product owner previews Customer reach and saves it internally; one item is held in Not now by hand.
  await actAs(page, "Product owner");
  expect(
    (await page.request.post("/api/kanban/placements", { data: { item: `report:${words[0]}`, lane: "not_now" } })).status(),
  ).toBe(200);
  await page.goto("/kanban");
  await expect(page.getByTestId("create-issues")).toBeHidden();
  await page.getByTestId("profiles-button").click();
  await page.getByTestId("profiles-menu").getByRole("button", { name: /Customer reach/ }).click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("review-changes").getByRole("button", { name: "Save 2 changes internally" }).click();
  await expect(page.getByTestId("board-notice")).toContainText("2 changes saved in In Stride");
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
  // Not for an item held in Not now.
  await expect(lane(page, "Not now").getByTestId("work-item")).toHaveCount(1);
  await expect(lane(page, "Not now").getByTestId("create-issue")).toHaveCount(0);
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
  await selection(page).getByRole("button", { name: "Create 1 Linear issue →" }).click();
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
  // The action is gone for the linked item, on its card and in its report; the other saved item still has both.
  await expect(toDo.getByTestId("create-issue")).toHaveCount(0);
  await expect(page.getByTestId("create-issue")).toHaveCount(1);
  await expect(page.getByTestId("create-issues")).toHaveText("Create Linear issues… (1)");
  await toDo.locator(`[data-key="${key}"]`).click();
  await expect(report(page).getByTestId("linear-mark")).toBeVisible();
  await expect(report(page).getByTestId("report-create-issue")).toBeHidden();
  await page.keyboard.press("Escape");
  await lane(page, "Backlog").getByTestId("work-item").click();
  await expect(report(page).getByTestId("report-create-issue")).toHaveText("Create Linear issue…");
  await page.keyboard.press("Escape");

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

  // A triager is offered none of it.
  await actAs(page, "Triager");
  await page.goto("/kanban");
  await expect(page.getByTestId("kanban")).toBeVisible();
  await expect(page.getByTestId("create-issue")).toHaveCount(0);
  await expect(page.getByTestId("create-issues")).toHaveCount(0);
});
