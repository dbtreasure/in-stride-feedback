import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, queryDatabase } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// Reach and Revenue previews on the Kanban, run against the actual app with
// the seeded numbers: the eleven Word reports grouped by hand through the
// app's own routes (lost headings: nine reports, eight firms, $4,000; blocked
// downloads: two reports, two firms, $30,000), the skipped-files report from
// the trial firm ($0), and one item already in delivery.

const HEADINGS = "Word loses heading styles";
const BLOCKED = "Word export never produces a file";
const MISSED = { reference: "ESQ-PR1R0001", attorney: 1, firm: 1 };
const DELIVERING = { reference: "ESQ-PR1R0002", attorney: 4, firm: 3 };
const MISSED_COMMENT = "I didn’t realize two files were skipped until I checked the results myself.";
/** Its title on the board: the start of the comment, cut at a word (lib/reports/title.ts). */
const MISSED_TITLE = "I didn’t realize two files were skipped until I checked the…";
const words = WORD_REPORTS.map((report) => report.reference);

const id = (prefix: string, n: number) => `${prefix}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Starts from a board with nothing on it: no groups, no placements, the reports raw. */
async function resetBoard(): Promise<void> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query("delete from work_item_rankings");
    await client.query("delete from work_item_placements");
    await client.query("delete from report_groupings");
    await client.query("delete from group_proposals");
    await client.query("delete from feedback_groups");
    await client.query(
      "delete from escalations where report_id in (select id from reports where reference like 'ESQ-PR1R%' or reference like 'ESQ-W0RD%')",
    );
    await client.query(
      "delete from internal_upvotes where report_id in (select id from reports where reference like 'ESQ-PR1R%' or reference like 'ESQ-W0RD%')",
    );
    await seedWordReports(client, {});
    const own: [typeof MISSED, string][] = [
      [MISSED, MISSED_COMMENT],
      [DELIVERING, "Citations lose their links in the exported PDF."],
    ];
    for (const [report, comment] of own) {
      await client.query(
        `insert into reports
           (reference, submission_key, source, attorney_id, firm_id, rating,
            comment, comment_source, commented_at)
         values ($1, $2, 'form', $3, $4, 'terrible', $5, 'accepted', now())
         on conflict do nothing`,
        [report.reference, `e2e-prioritization-${report.reference}`, id("a", report.attorney), id("f", report.firm), comment],
      );
    }
  } finally {
    await client.end();
  }
}

interface ApiItem {
  key: string;
  lane: string;
  draft: boolean;
  ranking: { profile: string; position: number } | null;
}

async function apiBoard(page: Page): Promise<ApiItem[]> {
  const response = await page.request.get("/api/kanban");
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: ApiItem[] }).items;
}

const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const item = (page: Page, key: string) => page.locator(`[data-testid="work-item"][data-key="${key}"]`);
const keysIn = (page: Page, name: string) =>
  lane(page, name)
    .getByTestId("work-item")
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-key")));
const review = (page: Page) => page.getByTestId("review-changes");
const saved = () =>
  queryDatabase<{ placements: number; rankings: number }>(
    `select (select count(*)::int from work_item_placements) as placements,
            (select count(*)::int from work_item_rankings) as rankings`,
  );

/** Where every card is and what it says, to show that something changed nothing. */
const snapshot = (page: Page) =>
  page.getByTestId("board-lanes").evaluate((board) =>
    Array.from(board.querySelectorAll('[data-testid="board-lane"]'), (column) => [
      column.getAttribute("data-lane"),
      Array.from(column.querySelectorAll('[data-testid="work-item"]'), (card) => (card as HTMLElement).innerText),
    ]),
  );

/**
 * Screenshots at the two widths, light and with the OS set to dark, kept with
 * the run's results for comparison with the approved design. The board is
 * light either way and never runs off the side of the screen.
 */
async function capture(page: Page, name: string, whole = true): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const board = await page.locator(".kb-page").evaluate((element) => ({
        sideways: element.scrollWidth - element.clientWidth,
        below: element.scrollHeight - element.clientHeight,
        surface: getComputedStyle(element.querySelector(".kb") as Element).backgroundColor,
        canvas: getComputedStyle(element.querySelector(".kb-lanes") as Element).backgroundColor,
        ink: getComputedStyle(element.querySelector(".kb") as Element).color,
      }));
      expect(board.sideways).toBeLessThanOrEqual(0);
      expect(board).toMatchObject({
        surface: "rgb(255, 255, 255)",
        canvas: "rgb(245, 247, 246)",
        ink: "rgb(32, 42, 38)",
      });
      // The board scrolls inside the page, so the window is made tall enough to show all of it.
      if (whole) await page.setViewportSize({ width, height: height + Math.max(0, board.below) });
      await page.screenshot({
        path: `e2e/.results/prioritization-screens/actual-${name}-${width}-${colorScheme}.png`,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

/**
 * A triager groups the reports and lets two stand alone; one is escalated and
 * upvoted. Leaves the page acting as the triager. Returns the work item keys.
 */
async function arrange(page: Page) {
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
  const headings = `group:${groupIds[HEADINGS]}`;
  const blocked = `group:${groupIds[BLOCKED]}`;
  const missed = `report:${MISSED.reference}`;
  const delivering = `report:${DELIVERING.reference}`;
  for (const reference of words.slice(1, 9)) {
    expect((await grouping(reference, { groupId: groupIds[HEADINGS] })).status()).toBe(200);
  }
  expect((await grouping(words[10] as string, { groupId: groupIds[BLOCKED] })).status()).toBe(200);
  for (const report of [MISSED, DELIVERING]) {
    expect((await grouping(report.reference, { standAlone: true })).status()).toBe(200);
  }
  expect(
    (
      await page.request.post(`/api/inbox/reports/${MISSED.reference}/escalation`, {
        data: { reason: "The omitted amendment may change the delivery deadline." },
      })
    ).status(),
  ).toBeLessThan(300);
  expect((await page.request.put(`/api/inbox/reports/${MISSED.reference}/upvote`)).status()).toBeLessThan(300);
  return { groupIds, headings, blocked, missed, delivering };
}

/** One item is already in delivery: staged by the owner, then moved on by its delivery status. */
async function deliver(page: Page, delivering: string): Promise<void> {
  expect((await page.request.post("/api/kanban/placements", { data: { item: delivering, lane: "backlog" } })).status()).toBe(200);
  await queryDatabase("update work_item_placements set saved_lane = 'in_progress', draft_lane = null");
}

test("the product owner previews Reach and Revenue, overrides by hand, and saves through Review changes", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await resetBoard();
  await enterEsquire(page);

  // An attorney may save nothing.
  const reachBody = { profile: "reach", expected: [] };
  expect((await page.request.post("/api/kanban/changes", { data: reachBody })).status()).toBe(403);

  const { headings, blocked, missed, delivering } = await arrange(page);

  // A triager is offered no profiles and no review, and may not apply a preview or save an order.
  await page.goto("/kanban");
  await expect(lane(page, "Needs decision").getByTestId("work-item")).toHaveCount(4);
  await expect(page.getByTestId("profiles-button")).toHaveCount(0);
  await expect(page.getByTestId("review-button")).toHaveCount(0);
  for (const data of [
    { profile: "reach", expected: [{ item: headings, lane: "to_do" }] },
    { profile: null, expected: [] },
  ]) {
    expect((await page.request.post("/api/kanban/changes", { data })).status()).toBe(403);
  }
  expect(await saved()).toEqual([{ placements: 0, rankings: 0 }]);

  // One item is already in delivery: staged by the owner, then moved on by its delivery status.
  await actAs(page, "Product owner");
  await deliver(page, delivering);
  await page.goto("/kanban");
  await expect(lane(page, "Needs decision").getByTestId("work-item")).toHaveCount(3);
  await expect(lane(page, "In progress").locator(`[data-key="${delivering}"]`)).toBeVisible();
  await expect(page.getByTestId("review-button")).toBeDisabled();
  await expect(page.getByTestId("review-button")).toHaveText("Review changes");

  // Prioritization profiles opens as a dropdown under its button.
  const profiles = page.getByTestId("profiles-button");
  const menu = page.getByTestId("profiles-menu");
  await expect(profiles).toHaveText("Prioritization profiles ⌄");
  await expect(menu).toBeHidden();
  await profiles.click();
  await expect(menu).toBeVisible();
  await expect(profiles).toHaveAttribute("aria-expanded", "true");
  const buttonBox = await profiles.boundingBox();
  const menuBox = await menu.boundingBox();
  expect(menuBox && buttonBox && menuBox.y >= buttonBox.y + buttonBox.height).toBe(true);
  const reach = menu.getByRole("button", { name: /Customer reach/ });
  const revenue = menu.getByRole("button", { name: /Revenue represented/ });
  await expect(menu.getByRole("button")).toHaveCount(2);
  await expect(reach).toContainText(`First: ${HEADINGS}, 8 firms.`);
  await expect(revenue).toContainText(`First: ${BLOCKED}, $30,000.`);
  await capture(page, "dropdown");

  // Pointing at a profile applies nothing.
  const before = await snapshot(page);
  for (const option of [reach, revenue]) {
    await option.hover();
    await expect(option).toHaveAttribute("aria-pressed", "false");
    expect(await snapshot(page)).toEqual(before);
    await expect(page.locator("[data-preview]")).toHaveCount(0);
    await expect(page.getByTestId("review-button")).toBeDisabled();
  }
  // Escape closes it and gives the button back the focus.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(profiles).toBeFocused();

  // Clicking Reach previews it: lost headings first, each item with its reason.
  await profiles.click();
  await reach.click();
  await expect(menu).toBeHidden();
  await expect(profiles).toHaveText("Customer reach ⌄");
  expect(await keysIn(page, "To do")).toEqual([headings]);
  expect(await keysIn(page, "Backlog")).toEqual([blocked, missed]);
  await expect(item(page, headings)).toHaveAttribute("data-preview", "reach");
  await expect(item(page, headings)).toContainText("Preview · Customer reach · Not saved");
  await expect(item(page, headings).getByTestId("work-item-reason")).toHaveText(
    "1st by reach: 8 distinct firms reported this.",
  );
  await expect(item(page, blocked).getByTestId("work-item-reason")).toHaveText(
    "2nd by reach: 2 distinct firms reported this.",
  );
  await expect(item(page, missed).getByTestId("work-item-reason")).toHaveText("3rd by reach: 1 firm reported this.");
  // The escalated, upvoted report is last all the same: neither is demand.
  await expect(item(page, missed).getByTestId("work-item-urgent")).toBeVisible();
  await expect(item(page, missed).getByTestId("work-item-upvotes")).toHaveText("1 internal upvote");
  // Work in delivery is fixed and says so.
  expect(await keysIn(page, "In progress")).toEqual([delivering]);
  await expect(item(page, delivering).getByTestId("work-item-fixed")).toHaveText(
    "Follows delivery status · Profiles leave it here",
  );
  await expect(item(page, delivering).getByTestId("work-item-reason")).toHaveCount(0);
  await expect(page.getByTestId("board-summary")).toHaveText("0 awaiting a decision · 3 previewed, not saved");
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (3)");
  // The preview names the first-placed item before anything else, with its figure, then the rest in order.
  const summary = page.getByTestId("preview-summary");
  await expect(summary.getByTestId("preview-first")).toContainText("First by reach");
  await expect(summary.getByTestId("preview-first")).toContainText(HEADINGS);
  await expect(summary.getByTestId("preview-first")).toContainText("8 distinct firms reported this.");
  await expect(summary.getByRole("listitem")).toHaveText([
    `${BLOCKED} · 2 distinct firms reported this.`,
    `${MISSED_TITLE} · 1 firm reported this. Urgent review`,
  ]);
  // The urgent cue is in the ranked summary too, on its item and as a count near the top.
  await expect(summary.getByTestId("preview-urgent")).toHaveCount(1);
  await expect(summary.getByRole("listitem").nth(1).getByTestId("preview-urgent")).toHaveText("Urgent review");
  await expect(summary.getByTestId("preview-urgent-count")).toHaveText("Urgent review 1 urgent in this preview");
  await expect(page.getByTestId("preview-scope")).toHaveCount(0);
  // A preview saves nothing.
  expect(await saved()).toEqual([{ placements: 1, rankings: 0 }]);
  await capture(page, "reach");
  // On a phone Backlog is drawn above To do, so the runner-up's card comes before the
  // winner's: the first-placed item is still the first thing on screen and in reading order.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(summary.getByTestId("preview-first")).toBeInViewport({ ratio: 1 });
  await expect(summary.getByTestId("preview-urgent-count")).toBeInViewport({ ratio: 1 });
  const firstBox = await summary.getByTestId("preview-first").boundingBox();
  const cardTops = await page
    .getByTestId("work-item")
    .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().top));
  expect(cardTops.every((top) => firstBox !== null && top > firstBox.y + firstBox.height)).toBe(true);
  expect(
    await page.getByTestId("kanban").evaluate((board) => {
      const named = Array.from(board.querySelectorAll('[data-testid="preview-first"] strong, [data-testid="work-item"] strong'));
      return named[0]?.textContent;
    }),
  ).toBe(HEADINGS);
  await page.setViewportSize({ width: 1280, height: 800 });

  // Clicking Revenue previews that instead: blocked downloads first.
  await profiles.click();
  await expect(reach).toHaveAttribute("aria-pressed", "true");
  await revenue.click();
  await expect(profiles).toHaveText("Revenue represented ⌄");
  expect(await keysIn(page, "To do")).toEqual([blocked]);
  expect(await keysIn(page, "Backlog")).toEqual([headings, missed]);
  await expect(item(page, blocked).getByTestId("work-item-reason")).toHaveText(
    "1st by revenue: 2 firms represent $30,000 in monthly recurring revenue.",
  );
  await expect(item(page, headings).getByTestId("work-item-reason")).toHaveText(
    "2nd by revenue: 8 firms represent $4,000 in monthly recurring revenue.",
  );
  await expect(item(page, missed).getByTestId("work-item-reason")).toHaveText(
    "3rd by revenue: 1 firm represents $0 in monthly recurring revenue.",
  );
  expect(await saved()).toEqual([{ placements: 1, rankings: 0 }]);

  // The owner moves the skipped-files investigation to first place by hand.
  await item(page, missed).dragTo(lane(page, "To do"));
  await expect(item(page, missed)).toHaveAttribute("data-draft", "true");
  expect(await keysIn(page, "To do")).toEqual([missed, blocked]);
  await expect(item(page, missed).getByTestId("work-item-fixed")).toHaveText("Placed by hand · Profiles leave it here");
  await expect(item(page, missed).getByTestId("work-item-reason")).toHaveCount(0);
  await expect(item(page, missed)).toContainText("Draft · Only you see this");
  // The other two are ranked without it.
  await expect(item(page, headings).getByTestId("work-item-reason")).toContainText("2nd by revenue");

  // It stays first when the profile changes, and changes back.
  await profiles.click();
  await reach.click();
  expect(await keysIn(page, "To do")).toEqual([missed, headings]);
  expect(await keysIn(page, "Backlog")).toEqual([blocked]);
  await expect(item(page, missed).getByTestId("work-item-fixed")).toBeVisible();
  await profiles.click();
  await revenue.click();
  expect(await keysIn(page, "To do")).toEqual([missed, blocked]);
  expect(await keysIn(page, "Backlog")).toEqual([headings]);
  expect(await keysIn(page, "In progress")).toEqual([delivering]);
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (3)");
  await capture(page, "revenue-override");

  // Meanwhile a triager sees none of it: not the preview, not the draft.
  const other = await browser.newContext();
  const triager = await other.newPage();
  await enterEsquire(triager);
  await actAs(triager, "Triager");
  await triager.goto("/kanban");
  await expect(lane(triager, "Needs decision").getByTestId("work-item")).toHaveCount(3);
  await expect(lane(triager, "To do").getByTestId("work-item")).toHaveCount(0);
  await expect(triager.locator("[data-draft], [data-preview]")).toHaveCount(0);
  await expect(triager.getByTestId("kanban")).not.toContainText("Preview");
  await expect(triager.getByTestId("kanban")).not.toContainText("Draft");
  for (const entry of (await apiBoard(triager)).filter((candidate) => candidate.key !== delivering)) {
    expect(entry).toMatchObject({ lane: "needs_decision", draft: false, ranking: null });
  }

  // Review changes lists every pending change, by hand or by profile, with the reason.
  await page.getByTestId("review-button").click();
  await expect(review(page)).toBeVisible();
  await expect(review(page).getByRole("heading", { name: "Review changes" })).toBeVisible();
  await expect(review(page).getByTestId("review-intro")).toContainText("2 feedback groups and 1 single report staged.");
  const changes = review(page).getByTestId("pending-change");
  await expect(changes).toHaveCount(3);
  await expect(changes.nth(0)).toContainText(MISSED_TITLE);
  await expect(changes.nth(0)).toContainText("Single report · 1 report · 1 firm");
  await expect(changes.nth(0)).toContainText("Needs decision → To do · Placed by hand");
  // The urgent cue stays with its item, and only that item, in the review.
  await expect(changes.nth(0).getByTestId("pending-change-urgent")).toHaveText("Urgent review");
  await expect(review(page).getByTestId("pending-change-urgent")).toHaveCount(1);
  await expect(review(page).getByTestId("review-scope")).toHaveText("3 items change");
  await expect(review(page).getByTestId("pending-change-outside")).toHaveCount(0);
  await expect(review(page).getByTestId("review-urgent-count")).toHaveText("Urgent review 1 urgent among these");
  await expect(changes.nth(1)).toContainText(BLOCKED);
  await expect(changes.nth(1)).toContainText("Needs decision → To do · Revenue represented");
  await expect(changes.nth(1)).toContainText("1st by revenue: 2 firms represent $30,000 in monthly recurring revenue.");
  await expect(changes.nth(2)).toContainText(HEADINGS);
  await expect(changes.nth(2)).toContainText("Feedback group · 9 reports · 8 firms");
  await expect(changes.nth(2)).toContainText("Needs decision → Backlog · Revenue represented");
  // The Linear handoff (ticket 12) offers only the one placed by hand: a preview is not a placement.
  // Nothing has been saved by looking.
  await expect(review(page).getByTestId("handoff-start")).toHaveText("Create Linear issues (1) →");
  await expect(review(page).getByTestId("review-actions").getByRole("button")).toHaveCount(2);
  expect(await saved()).toEqual([{ placements: 2, rankings: 0 }]);
  await capture(page, "review", false);

  // On a short phone screen the urgent count is seen before scrolling, and the last
  // change scrolls clear of the sticky action bar.
  for (const [width, height] of [
    [390, 844],
    [390, 480],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await review(page).evaluate((element) => element.scrollTo(0, 0));
    await expect(review(page).getByTestId("review-urgent-count")).toBeInViewport({ ratio: 1 });
    await changes.nth(2).scrollIntoViewIfNeeded();
    await review(page).evaluate((element) => element.scrollTo(0, element.scrollHeight));
    const last = await changes.nth(2).boundingBox();
    const bar = await review(page).locator(".kb-editbar").boundingBox();
    expect(last && bar && last.y + last.height <= bar.y + 1).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Back to the board keeps everything staged.
  await review(page).getByRole("button", { name: "Back to board" }).click();
  await expect(review(page)).toBeHidden();
  expect(await keysIn(page, "To do")).toEqual([missed, blocked]);

  // Saved from a phone: the action says what it does and the confirmation is on screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("review-button").click();
  const save = review(page).getByRole("button", { name: "Save 3 changes internally" });
  await expect(save).toBeInViewport();
  await save.click();
  await expect(review(page)).toBeHidden();
  await expect(page.getByTestId("board-notice")).toHaveText("3 changes saved in In Stride. Nothing was sent on.");
  await expect(page.getByTestId("board-notice")).toBeInViewport();
  await expect(profiles).toHaveText("Prioritization profiles ⌄");
  await expect(page.getByTestId("review-button")).toBeDisabled();
  await expect(page.locator("[data-draft], [data-preview]")).toHaveCount(0);
  expect(await keysIn(page, "To do")).toEqual([missed, blocked]);
  expect(await keysIn(page, "Backlog")).toEqual([headings]);
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(
    await queryDatabase(
      `select coalesce(g.title, r.reference) as item, p.saved_lane, p.draft_lane, k.profile, k.position
         from work_item_placements p
         left join feedback_groups g on g.id = p.group_id
         left join reports r on r.id = p.report_id
         left join work_item_rankings k on k.group_id = p.group_id or k.report_id = p.report_id
        order by 1`,
    ),
  ).toEqual([
    { item: MISSED.reference, saved_lane: "to_do", draft_lane: null, profile: null, position: null },
    { item: DELIVERING.reference, saved_lane: "in_progress", draft_lane: null, profile: null, position: null },
    { item: BLOCKED, saved_lane: "to_do", draft_lane: null, profile: "revenue", position: 1 },
    { item: HEADINGS, saved_lane: "backlog", draft_lane: null, profile: "revenue", position: 2 },
  ]);
  await capture(page, "saved");

  // Now the triager sees the saved placements, in the same order.
  await triager.reload();
  expect(await keysIn(triager, "To do")).toEqual([missed, blocked]);
  expect(await keysIn(triager, "Backlog")).toEqual([headings]);
  expect(await keysIn(triager, "In progress")).toEqual([delivering]);
  await other.close();

  // A later Reach preview still leaves the hand-placed item first and moves the other two.
  await profiles.click();
  await reach.click();
  expect(await keysIn(page, "To do")).toEqual([missed, headings]);
  expect(await keysIn(page, "Backlog")).toEqual([blocked]);
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (2)");
  // Discarding from Review changes drops the preview and saves nothing.
  await page.getByTestId("review-button").click();
  await review(page).getByRole("button", { name: "Discard changes" }).click();
  await expect(review(page)).toBeHidden();
  await expect(page.getByTestId("board-notice")).toHaveText("Changes discarded. Nothing was saved.");
  expect(await keysIn(page, "To do")).toEqual([missed, blocked]);
  expect(await keysIn(page, "Backlog")).toEqual([headings]);
  // The confirmation goes as soon as something else is staged: a preview, or a move by hand.
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await profiles.click();
    await reach.click();
    await expect(page.getByTestId("board-notice")).toHaveCount(0);
    await page.getByTestId("review-button").click();
    await review(page).getByRole("button", { name: "Discard changes" }).click();
    await expect(page.getByTestId("board-notice")).toHaveText("Changes discarded. Nothing was saved.");
    // A move by hand clears it too. The item moved is the one already placed by hand.
    await item(page, missed).click();
    await page.getByTestId("report-dialog").getByLabel("Destination").selectOption({ label: "Backlog" });
    await page.getByTestId("report-dialog").getByRole("button", { name: "Stage report for Backlog" }).click();
    await expect(item(page, missed)).toHaveAttribute("data-draft", "true");
    await expect(page.getByTestId("board-notice")).toHaveCount(0);
    await page.getByRole("button", { name: "Discard drafts" }).click();
    await expect(page.locator("[data-draft]")).toHaveCount(0);
    await expect(page.getByTestId("board-notice")).toHaveText("Changes discarded. Nothing was saved.");
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await keysIn(page, "To do")).toEqual([missed, blocked]);
  expect(
    await queryDatabase("select profile, position from work_item_rankings order by position"),
  ).toEqual([
    { profile: "revenue", position: 1 },
    { profile: "revenue", position: 2 },
  ]);
});

test("a preview on a filtered board says what it changes outside the filter, lists it all, and saves exactly that", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetBoard();
  await enterEsquire(page);
  const { groupIds, headings, blocked, missed, delivering } = await arrange(page);
  await actAs(page, "Product owner");
  await deliver(page, delivering);

  // The board is filtered to one feedback group: one card shows, two more eligible items do not.
  await page.goto(`/kanban?group=${groupIds[BLOCKED]}`);
  await expect(page.getByRole("heading", { name: BLOCKED, level: 2 })).toBeVisible();
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(item(page, blocked)).toBeVisible();

  // The menu says, before anything is previewed, how much of each profile's change is hidden.
  const profiles = page.getByTestId("profiles-button");
  const menu = page.getByTestId("profiles-menu");
  await profiles.click();
  const OUTSIDE = "3 items change · 2 are outside the current filter";
  await expect(menu.getByTestId("profile-scope")).toHaveText([OUTSIDE, OUTSIDE]);
  await expect(menu).toContainText("A preview covers the whole board and saves nothing.");
  await capture(page, "filtered-dropdown");

  // Reach is previewed over the whole board; the one visible card is the runner-up.
  await menu.getByRole("button", { name: /Customer reach/ }).click();
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  expect(await keysIn(page, "Backlog")).toEqual([blocked]);
  await expect(item(page, blocked).getByTestId("work-item-reason")).toHaveText(
    "2nd by reach: 2 distinct firms reported this.",
  );
  // The summary names the hidden first-placed item and says how many changes are out of sight.
  await expect(page.getByTestId("preview-first")).toContainText(HEADINGS);
  await expect(page.getByTestId("preview-first")).toContainText("8 distinct firms reported this.");
  await expect(page.getByTestId("preview-scope")).toHaveText(`${OUTSIDE}. Review changes lists them all.`);
  // The line under the heading and the button count the same three changes, and say where they are.
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByTestId("board-summary")).toHaveText(
      "0 awaiting a decision · 3 to review, not saved · 1 shown, 2 outside the current filter",
    );
    await expect(page.getByTestId("review-button")).toHaveText("Review changes (3)");
    // The hidden urgent report is flagged in the summary before any scrolling.
    await expect(page.getByTestId("preview-urgent-count")).toHaveText("Urgent review 1 urgent in this preview");
    await expect(page.getByTestId("preview-urgent-count")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("preview-summary").getByRole("listitem").nth(1)).toContainText("Urgent review");
  }
  expect(await saved()).toEqual([{ placements: 1, rankings: 0 }]);
  await capture(page, "filtered-reach");

  // Review changes lists every affected item, hidden ones by name, with the count and the urgent cue.
  await page.getByTestId("review-button").click();
  await expect(review(page).getByTestId("review-scope")).toHaveText(OUTSIDE);
  const changes = review(page).getByTestId("pending-change");
  await expect(changes).toHaveCount(3);
  await expect(changes.nth(0)).toContainText(HEADINGS);
  await expect(changes.nth(0)).toContainText("Needs decision → To do · Customer reach");
  await expect(changes.nth(0)).toContainText("1st by reach: 8 distinct firms reported this.");
  await expect(changes.nth(0)).toHaveAttribute("data-outside", "true");
  await expect(changes.nth(0).getByTestId("pending-change-outside")).toBeVisible();
  await expect(changes.nth(1)).toContainText(BLOCKED);
  await expect(changes.nth(1)).toContainText("Needs decision → Backlog · Customer reach");
  await expect(changes.nth(1).getByTestId("pending-change-outside")).toHaveCount(0);
  await expect(changes.nth(2)).toContainText(MISSED_TITLE);
  await expect(changes.nth(2)).toContainText("Needs decision → Backlog · Customer reach");
  await expect(changes.nth(2)).toContainText("3rd by reach: 1 firm reported this.");
  await expect(changes.nth(2).getByTestId("pending-change-outside")).toBeVisible();
  // Only the escalated report carries the urgent cue.
  await expect(changes.nth(2).getByTestId("pending-change-urgent")).toHaveText("Urgent review");
  await expect(review(page).getByTestId("pending-change-urgent")).toHaveCount(1);
  await capture(page, "filtered-review", false);

  // What is saved is exactly what was listed: the same items, each in the lane shown.
  const listed = await changes.evaluateAll((rows) =>
    rows.map((row) => [row.getAttribute("data-key"), row.getAttribute("data-to")]),
  );
  expect(listed).toEqual([
    [headings, "to_do"],
    [blocked, "backlog"],
    [missed, "backlog"],
  ]);
  await review(page).getByRole("button", { name: "Save 3 changes internally" }).click();
  await expect(page.getByTestId("board-notice")).toHaveText("3 changes saved in In Stride. Nothing was sent on.");
  const stored = (await apiBoard(page))
    .filter((entry) => entry.ranking !== null)
    .sort((a, b) => (a.ranking?.position ?? 0) - (b.ranking?.position ?? 0))
    .map((entry) => [entry.key, entry.lane]);
  expect(stored).toEqual(listed);
  expect(await saved()).toEqual([{ placements: 4, rankings: 3 }]);
  // The item in delivery was never part of it.
  expect((await apiBoard(page)).find((entry) => entry.key === delivering)).toMatchObject({
    lane: "in_progress",
    ranking: null,
  });
});

test("a manual move staged over a saved Reach plan and then discarded leaves the plan as it was", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await resetBoard();
  await enterEsquire(page);
  const { headings, blocked, missed } = await arrange(page);
  await actAs(page, "Product owner");
  await page.goto("/kanban");
  const profiles = page.getByTestId("profiles-button");
  const menu = page.getByTestId("profiles-menu");
  const rankings = () =>
    queryDatabase(
      `select coalesce(g.title, r.reference) as item, k.profile, k.position, p.saved_lane, p.draft_lane
         from work_item_rankings k
         left join feedback_groups g on g.id = k.group_id
         left join reports r on r.id = k.report_id
         join work_item_placements p on p.group_id = k.group_id or p.report_id = k.report_id
        order by k.position`,
    );

  /** Moves the skipped-files report to To do by hand, from its report opened over the board. */
  const stageToDo = async () => {
    await item(page, missed).click();
    await page.getByTestId("report-dialog").getByLabel("Destination").selectOption({ label: "To do" });
    await page.getByTestId("report-dialog").getByRole("button", { name: "Stage report for To do" }).click();
    await expect(page.getByTestId("report-dialog")).toHaveCount(0);
    await expect(item(page, missed)).toHaveAttribute("data-draft", "true");
  };

  // The owner saves a Reach plan.
  await profiles.click();
  await menu.getByRole("button", { name: /Customer reach/ }).click();
  await page.getByTestId("review-button").click();
  await review(page).getByRole("button", { name: /^Save \d+ changes internally$/ }).click();
  await expect(page.getByTestId("board-notice")).toContainText("saved in In Stride");
  const plan = await rankings();
  expect(plan.slice(0, 3)).toEqual([
    { item: HEADINGS, profile: "reach", position: 1, saved_lane: "to_do", draft_lane: null },
    { item: BLOCKED, profile: "reach", position: 2, saved_lane: "backlog", draft_lane: null },
    { item: MISSED.reference, profile: "reach", position: 3, saved_lane: "backlog", draft_lane: null },
  ]);

  // A triager watches the same board.
  const other = await browser.newContext();
  const triager = await other.newPage();
  await enterEsquire(triager);
  await actAs(triager, "Triager");
  await triager.goto("/kanban");
  const savedBoard = async () => {
    await triager.reload();
    expect(await keysIn(triager, "To do")).toEqual([headings]);
    expect((await keysIn(triager, "Backlog")).slice(0, 2)).toEqual([blocked, missed]);
    await expect(triager.locator("[data-draft], [data-preview]")).toHaveCount(0);
    await expect(triager.getByTestId("kanban")).not.toContainText("Draft");
    for (const entry of (await apiBoard(triager)).filter((candidate) => [headings, blocked, missed].includes(candidate.key))) {
      expect(entry.draft).toBe(false);
      expect(entry.ranking).toMatchObject({ profile: "reach" });
    }
  };
  await savedBoard();

  // The owner stages moving the skipped-files report to To do by hand: a draft over the saved lane.
  await stageToDo();
  expect((await keysIn(page, "To do")).slice(0, 2)).toEqual([missed, headings]);
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (1)");
  // Its ranking is still stored, and while the draft stands a preview leaves it alone.
  expect((await rankings()).map((row) => [row.item, row.position, row.saved_lane, row.draft_lane])).toContainEqual([
    MISSED.reference,
    3,
    "backlog",
    "to_do",
  ]);
  await profiles.click();
  await menu.getByRole("button", { name: /Revenue represented/ }).click();
  await expect(item(page, missed).getByTestId("work-item-fixed")).toHaveText("Placed by hand · Profiles leave it here");
  await expect(item(page, missed).getByTestId("work-item-reason")).toHaveCount(0);
  await profiles.click();
  await menu.getByRole("button", { name: /Revenue represented/ }).click();
  await expect(page.locator("[data-preview]")).toHaveCount(0);
  // During the draft the triager sees the saved plan and nothing of the draft.
  await savedBoard();

  // The owner discards the draft and reloads.
  await page.getByRole("button", { name: "Discard drafts" }).click();
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  await page.reload();
  expect(await keysIn(page, "To do")).toEqual([headings]);
  expect((await keysIn(page, "Backlog")).slice(0, 2)).toEqual([blocked, missed]);
  await expect(page.getByTestId("review-button")).toBeDisabled();
  // The stored plan is exactly the one saved: lanes, profile and positions.
  expect(await rankings()).toEqual(plan);
  await savedBoard();

  // The report is eligible for a Revenue preview again, with its own reason.
  await profiles.click();
  await menu.getByRole("button", { name: /Revenue represented/ }).click();
  await expect(item(page, missed)).toHaveAttribute("data-preview", "revenue");
  await expect(item(page, missed).getByTestId("work-item-reason")).toContainText("by revenue: 1 firm represents $0");
  await expect(item(page, missed).getByTestId("work-item-fixed")).toHaveCount(0);
  expect(await keysIn(page, "To do")).toEqual([blocked]);
  await page.getByRole("button", { name: "Stop previewing" }).click();

  // A manual move that is confirmed still sticks: saved by hand, unranked, skipped by later previews.
  await stageToDo();
  await page.getByTestId("review-button").click();
  await review(page).getByRole("button", { name: "Save 1 change internally" }).click();
  await expect(page.getByTestId("board-notice")).toHaveText("1 change saved in In Stride. Nothing was sent on.");
  await page.reload();
  expect((await rankings()).map((row) => row.item)).not.toContain(MISSED.reference);
  await profiles.click();
  await menu.getByRole("button", { name: /Revenue represented/ }).click();
  await expect(item(page, missed).getByTestId("work-item-fixed")).toHaveText("Placed by hand · Profiles leave it here");
  expect((await keysIn(page, "To do")).slice(0, 2)).toEqual([missed, blocked]);
  await triager.reload();
  expect((await keysIn(triager, "To do")).slice(0, 2)).toEqual([missed, headings]);
  await other.close();
});
