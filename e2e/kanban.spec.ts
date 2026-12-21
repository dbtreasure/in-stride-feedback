import { expect, test, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, queryDatabase } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// The Kanban as the internal roadmap, run against the actual app: work items
// with their separate figures, the product owner's hold and private draft,
// the report opened over the board, and what a triager and an attorney get.
// The data is disposable: the eleven Word reports and three reports written
// here, grouped by hand through the app's own routes.

const HEADINGS = "Word loses heading styles";
const BLOCKED = "Word export never produces a file";
const MISSED = { reference: "ESQ-KANB0001", attorney: 1, firm: 1 };
const DELIVERING = { reference: "ESQ-KANB0002", attorney: 4, firm: 3 };
const DELIVERED = { reference: "ESQ-KANB0003", attorney: 5, firm: 4 };
const MISSED_COMMENT = "I didn’t realize two files were skipped until I checked the results myself.";
const MISSED_TITLE = "I didn’t realize two files were skipped until I checked the…";
const REASON = "Kestrel-reason: the omitted amendment may change the delivery deadline.";
const words = WORD_REPORTS.map((report) => report.reference);

const id = (prefix: string, n: number) => `${prefix}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Starts from a board with nothing on it: no groups, no placements, the reports raw. */
async function resetBoard(): Promise<void> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query("delete from work_item_placements");
    await client.query("delete from report_groupings");
    await client.query("delete from group_proposals");
    await client.query("delete from feedback_groups");
    await client.query(
      "delete from escalations where report_id in (select id from reports where reference like 'ESQ-KANB%' or reference like 'ESQ-W0RD%')",
    );
    await client.query(
      "delete from internal_upvotes where report_id in (select id from reports where reference like 'ESQ-KANB%' or reference like 'ESQ-W0RD%')",
    );
    await seedWordReports(client, {});
    const own: [typeof MISSED, string][] = [
      [MISSED, MISSED_COMMENT],
      [DELIVERING, "Citations lose their links in the exported PDF."],
      [DELIVERED, "Uploaded exhibits kept their old names."],
    ];
    for (const [report, comment] of own) {
      await client.query(
        `insert into reports
           (reference, submission_key, source, attorney_id, firm_id, rating,
            comment, comment_source, commented_at)
         values ($1, $2, 'form', $3, $4, 'terrible', $5, 'accepted', now())
         on conflict do nothing`,
        [report.reference, `e2e-kanban-${report.reference}`, id("a", report.attorney), id("f", report.firm), comment],
      );
    }
  } finally {
    await client.end();
  }
}

interface ApiItem {
  key: string;
  title: string;
  groupId: string | null;
  lane: string;
  draft: boolean;
}

async function apiBoard(page: Page): Promise<ApiItem[]> {
  const response = await page.request.get("/api/kanban");
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: ApiItem[] }).items;
}

const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const item = (page: Page, key: string) => page.locator(`[data-testid="work-item"][data-key="${key}"]`);
const dialog = (page: Page) => page.getByTestId("report-dialog");
/** Whether the element's box lies wholly inside the window. */
async function inWindow(page: Page, target: Locator): Promise<boolean> {
  const box = await target.boundingBox();
  const size = page.viewportSize();
  return (
    box !== null &&
    size !== null &&
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= size.width &&
    box.y + box.height <= size.height
  );
}
/**
 * Drags a card to a lane. The lane is brought into view first: a board that
 * scrolls between pressing the card and moving it would put another card
 * under the pointer, and the browser drags whatever is there.
 */
async function drag(page: Page, key: string, to: string): Promise<void> {
  await lane(page, to).scrollIntoViewIfNeeded();
  await item(page, key).dragTo(lane(page, to));
}
const boardScroll = (page: Page) => page.evaluate(() => document.querySelector(".kb-page")?.scrollTop);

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
        path: `e2e/.results/kanban-screens/actual-${name}-${width}-${colorScheme}.png`,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("the product owner holds and drafts work items on the Kanban; a triager sees only what is saved", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await resetBoard();
  await enterEsquire(page);

  // An attorney gets none of it: no page, no data, no placement.
  expect((await page.request.get("/api/kanban")).status()).toBe(403);
  expect(
    (await page.request.post("/api/kanban/placements", { data: { item: `report:${MISSED.reference}`, lane: "not_now" } }))
      .status(),
  ).toBe(403);
  await page.goto("/kanban");
  await expect(page.getByText("In Stride is for triage and product staff.")).toBeVisible();
  await expect(page.getByTestId("kanban")).toHaveCount(0);

  // The product owner lands on the Kanban. Nothing has been triaged, so it is empty and says so.
  await actAs(page, "Product owner");
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByRole("heading", { name: "Decide what’s next" })).toBeVisible();
  await expect(page.getByTestId("work-item")).toHaveCount(0);
  await expect(lane(page, "Needs decision")).toContainText("No work items yet.");
  for (const name of ["Needs decision", "Not now", "Backlog", "To do", "In progress"]) {
    await expect(lane(page, name)).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Recently completed · 0" })).toBeVisible();
  await capture(page, "empty");

  // A triager groups the reports, lets three stand alone, escalates one and upvotes another.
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
  for (const reference of words.slice(1, 9)) {
    expect((await grouping(reference, { groupId: groupIds[HEADINGS] })).status()).toBe(200);
  }
  expect((await grouping(words[10] as string, { groupId: groupIds[BLOCKED] })).status()).toBe(200);
  for (const report of [MISSED, DELIVERING, DELIVERED]) {
    expect((await grouping(report.reference, { standAlone: true })).status()).toBe(200);
  }
  const missed = `report:${MISSED.reference}`;
  const delivering = `report:${DELIVERING.reference}`;
  const delivered = `report:${DELIVERED.reference}`;
  expect(
    (await page.request.post(`/api/inbox/reports/${MISSED.reference}/escalation`, { data: { reason: REASON } })).status(),
  ).toBeLessThan(300);
  expect((await page.request.put(`/api/inbox/reports/${words[0]}/upvote`)).status()).toBeLessThan(300);

  // A triager may not place anything.
  const refused = await page.request.post("/api/kanban/placements", { data: { item: blocked, lane: "not_now" } });
  expect(refused.status()).toBe(403);
  expect((await page.request.delete("/api/kanban/drafts")).status()).toBe(403);

  // The product owner finds every work item awaiting a decision, each with its own figures.
  await actAs(page, "Product owner");
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(lane(page, "Needs decision").getByTestId("work-item")).toHaveCount(5);
  await expect(page.getByTestId("board-summary")).toHaveText("5 awaiting a decision");
  await expect(item(page, headings)).toContainText("Feedback group");
  await expect(item(page, headings).getByTestId("work-item-demand")).toContainText("9 reports · 8 firms");
  await expect(item(page, headings).getByTestId("work-item-revenue")).toHaveText("$4,000 MRR");
  await expect(item(page, headings).getByTestId("work-item-upvotes")).toHaveText("1 internal upvote");
  await expect(item(page, blocked).getByTestId("work-item-demand")).toContainText("2 reports · 2 firms");
  await expect(item(page, blocked).getByTestId("work-item-revenue")).toHaveText("$30,000 MRR");
  await expect(item(page, blocked).getByTestId("work-item-upvotes")).toHaveText("0 internal upvotes");
  await expect(item(page, missed)).toContainText("Single report");
  // Titled by the start of the attorney's comment, cut at a word.
  await expect(item(page, missed).locator("strong")).toHaveText(MISSED_TITLE);
  await expect(item(page, missed).getByTestId("work-item-demand")).toContainText("1 report · 1 firm");
  await expect(item(page, missed).getByTestId("work-item-revenue")).toHaveText("$0 MRR");
  // The urgent cue is on the card; its reason is not anywhere on the board.
  await expect(item(page, missed).getByTestId("work-item-urgent")).toHaveText("Urgent review");
  await expect(item(page, headings).getByTestId("work-item-urgent")).toHaveCount(0);
  await expect(page.getByTestId("kanban")).not.toContainText("Kestrel-reason");

  // At 1280x720 the urgent work leads its lane and shows without scrolling the board.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(lane(page, "Needs decision").getByTestId("work-item").first()).toHaveAttribute("data-key", missed);
  expect(await boardScroll(page)).toBe(0);
  expect(await inWindow(page, item(page, missed))).toBe(true);

  // At phone width: one navigation, a compact top, and cards that use the width.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("navigation")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Kanban", exact: true })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Inbox", exact: true })).toHaveCount(1);
  // The board starts within the top eighth or so of the phone screen.
  const top = await page.locator(".kb-page").evaluate((board) => board.getBoundingClientRect().top);
  expect(top).toBeLessThanOrEqual(112);
  // Five cards in the lane: two pairs, and the odd one out takes the whole row.
  const cards = await lane(page, "Needs decision")
    .getByTestId("work-item")
    .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().width)));
  expect(cards).toHaveLength(5);
  expect(cards[4]).toBeGreaterThanOrEqual((cards[0] ?? 0) * 2);

  // Hold the blocked downloads in Not now, from the report opened over the board.
  await item(page, blocked).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("heading", { name: BLOCKED })).toBeVisible();
  await dialog(page).getByLabel("Destination").selectOption({ label: "Not now" });
  // The button says what the decision does: this one only saves inside In Stride.
  await expect(dialog(page).getByRole("button", { name: /^Stage group for/ })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Save in Not now · Internal only" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(lane(page, "Not now").getByTestId("work-item")).toHaveCount(1);
  await expect(lane(page, "Not now").locator(`[data-key="${blocked}"]`)).toContainText("Saved internally");
  await expect(page.getByTestId("board-help")).toContainText("Saved in Not now.");
  // The confirmation and its Undo are in view at phone width, wherever the board is scrolled.
  // (Ending at the top, where the rest of this check expects the board to be.)
  for (const to of ["bottom", "top"] as const) {
    await page.locator(".kb-page").evaluate((board, where) => board.scrollTo(0, where === "top" ? 0 : board.scrollHeight), to);
    expect(await inWindow(page, page.getByTestId("board-help"))).toBe(true);
    expect(await inWindow(page, page.getByRole("button", { name: "Undo" }))).toBe(true);
  }
  // A card alone in its lane takes the lane's full width.
  const alone = await lane(page, "Not now").evaluate((region) => {
    const card = region.querySelector('[data-testid="work-item"]') as Element;
    const style = getComputedStyle(region);
    const inner = region.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { card: card.getBoundingClientRect().width, inner };
  });
  expect(alone.card).toBeGreaterThanOrEqual(alone.inner - 1);
  await capture(page, "held-undo", false);
  expect(await queryDatabase("select saved_lane, draft_lane from work_item_placements")).toEqual([
    { saved_lane: "not_now", draft_lane: null },
  ]);

  // Undo puts it back; holding it again saves it again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(lane(page, "Needs decision").getByTestId("work-item")).toHaveCount(5);
  expect(await queryDatabase("select saved_lane from work_item_placements")).toEqual([]);
  await drag(page, blocked, "Not now");
  await expect(lane(page, "Not now").locator(`[data-key="${blocked}"]`)).toContainText("Saved internally");

  // Stage the lost headings for To do: a draft, marked as the owner's alone.
  await drag(page, headings, "To do");
  await expect(lane(page, "To do").locator(`[data-key="${headings}"]`)).toHaveAttribute("data-draft", "true");
  await expect(item(page, headings)).toContainText("Draft · Only you see this");

  // Two more items, staged then moved on by delivery status (as a linked Linear issue will).
  for (const key of [delivering, delivered]) {
    expect((await page.request.post("/api/kanban/placements", { data: { item: key, lane: "backlog" } })).status()).toBe(200);
  }
  await queryDatabase(
    `update work_item_placements p set saved_lane = case r.reference when $1 then 'in_progress' else 'completed' end::placement_lane,
            draft_lane = null
       from reports r where r.id = p.report_id and r.reference in ($1, $2)`,
    [DELIVERING.reference, DELIVERED.reference],
  );
  await page.reload();
  await expect(lane(page, "In progress").locator(`[data-key="${delivering}"]`)).toBeVisible();
  await expect(page.getByTestId("board-summary")).toHaveText("1 awaiting a decision · 1 saved internally · 1 draft");
  // Completed work is listed under the board.
  await page.getByRole("button", { name: "Recently completed · 1" }).click();
  await expect(page.getByTestId("board-completed").locator(`[data-key="${delivered}"]`)).toBeVisible();
  await capture(page, "populated");
  // Work that follows delivery status cannot be moved from the board.
  await item(page, delivering).click();
  await expect(dialog(page).getByTestId("report-dialog-lane")).toHaveText("In progress · Follows delivery status");
  await expect(dialog(page).getByLabel("Destination")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(
    (await page.request.post("/api/kanban/placements", { data: { item: delivering, lane: "not_now" } })).status(),
  ).toBe(409);

  // The urgent report opens over the board with the escalation as the report shows it.
  await item(page, missed).click();
  await expect(dialog(page).getByRole("heading", { name: "Triage report" })).toBeVisible();
  await expect(dialog(page).getByTestId("triage-card-reference")).toHaveText(MISSED.reference);
  await expect(dialog(page).getByTestId("triage-card-comment")).toHaveText(MISSED_COMMENT);
  await expect(dialog(page)).toContainText(REASON);
  await capture(page, "report-open", false);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/kanban$/);

  // Filter and scroll survive opening a report, switching originals, and closing it.
  await page.setViewportSize({ width: 390, height: 520 });
  await page.getByLabel("Search the board").fill("word");
  await expect(page.getByTestId("work-item")).toHaveCount(2);
  await expect(page).toHaveURL(/\/kanban\?q=word$/);
  await item(page, headings).scrollIntoViewIfNeeded();
  const scrolled = await boardScroll(page);
  expect(scrolled).toBeGreaterThan(0);
  for (const close of ["button", "escape"] as const) {
    await item(page, headings).click();
    await expect(dialog(page)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/kanban\\?q=word&report=${words[0]}$`));
    await expect(dialog(page).getByTestId("triage-card-reference")).toHaveText(words[0] as string);
    await dialog(page).getByLabel("Original reports").selectOption(words[2] as string);
    await expect(dialog(page).getByTestId("triage-card-reference")).toHaveText(words[2] as string);
    await expect(dialog(page).getByTestId("triage-card-firm")).toContainText("Hale Law");
    if (close === "button") await dialog(page).getByRole("button", { name: "Close" }).click();
    else await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/kanban\?q=word$/);
    await expect(page.getByLabel("Search the board")).toHaveValue("word");
    await expect(page.getByTestId("work-item")).toHaveCount(2);
    expect(await boardScroll(page)).toBe(scrolled);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByLabel("Search the board")).toHaveValue("");

  // A link to one feedback group filters the board to it, and the filter outlives the report.
  await page.goto(`/kanban?group=${groupIds[HEADINGS]}`);
  await expect(page.getByRole("heading", { name: HEADINGS, level: 2 })).toBeVisible();
  await expect(page.getByLabel("Filter board by feedback group")).toHaveValue(groupIds[HEADINGS] as string);
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await item(page, headings).click();
  await expect(dialog(page).getByTestId("triage-card-reference")).toHaveText(words[0] as string);
  await expect(page).toHaveURL(new RegExp(`/kanban\\?group=${groupIds[HEADINGS]}&report=${words[0]}$`));
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(new RegExp(`/kanban\\?group=${groupIds[HEADINGS]}$`));
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(item(page, headings)).toBeFocused();
  // A group that does not exist, or is no group at all, filters nothing and breaks nothing.
  for (const unknown of ["0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e", "nonsense"]) {
    await page.goto(`/kanban?group=${unknown}`);
    await expect(lane(page, "Needs decision")).toBeVisible();
    await expect(page.getByTestId("work-item")).toHaveCount(4);
    await expect(page.getByLabel("Filter board by feedback group")).toHaveValue("");
  }

  // The triager sees the saved hold and delivery lanes, and nothing of the draft.
  await actAs(page, "Triager");
  await page.goto("/kanban");
  await expect(page.getByRole("heading", { name: "All work" })).toBeVisible();
  await expect(lane(page, "Not now").locator(`[data-key="${blocked}"]`)).toBeVisible();
  await expect(lane(page, "Needs decision").locator(`[data-key="${headings}"]`)).toBeVisible();
  await expect(lane(page, "To do").getByTestId("work-item")).toHaveCount(0);
  await expect(lane(page, "In progress").locator(`[data-key="${delivering}"]`)).toBeVisible();
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  await expect(page.getByTestId("kanban")).not.toContainText("Draft");
  await expect(page.getByRole("button", { name: "Discard drafts" })).toHaveCount(0);
  const seen = await apiBoard(page);
  expect(seen.find((entry) => entry.key === headings)).toMatchObject({ lane: "needs_decision", draft: false });
  expect(seen.find((entry) => entry.key === blocked)).toMatchObject({ lane: "not_now", draft: false });
  expect(JSON.stringify(seen)).not.toContain("to_do");
  // The urgent cue reaches the triager's card and the row of the report itself.
  await expect(item(page, missed).getByTestId("work-item-urgent")).toHaveText("Urgent review");
  // A triager opens reports from the board too, but is offered no destination.
  await item(page, headings).getByRole("link", { name: new RegExp(`Report ${words[1]}`) }).click();
  await expect(dialog(page).getByTestId("triage-card-reference")).toHaveText(words[1] as string);
  await expect(dialog(page).getByTestId("report-dialog-lane")).toHaveText("Needs decision");
  await expect(dialog(page).getByLabel("Destination")).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: /^(Stage|Save in|Apply)/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await capture(page, "triager");

  // The owner's draft is still there for the owner, and can be discarded.
  await actAs(page, "Product owner");
  await expect(lane(page, "To do").locator(`[data-key="${headings}"]`)).toHaveAttribute("data-draft", "true");
  await page.getByRole("button", { name: "Discard drafts" }).click();
  await expect(lane(page, "Needs decision").locator(`[data-key="${headings}"]`)).toBeVisible();
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  // The saved hold is untouched by discarding drafts.
  await expect(lane(page, "Not now").locator(`[data-key="${blocked}"]`)).toBeVisible();
});
