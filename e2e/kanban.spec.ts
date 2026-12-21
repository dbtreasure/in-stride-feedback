import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, queryDatabase } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// The Kanban as staff use it, run against the actual app: seven columns, a
// card for every active report and one for each approved group, AI flags kept
// apart from confirmed urgency, and the same abilities for both staff roles.
// The data is disposable: the eleven Word reports and three reports written
// here. Groups are approved straight in the test database, so this covers the
// board, not the Inbox screens that group reports.

const HEADINGS = "Word loses heading styles";
const BLOCKED = "Word export never produces a file";
const MISSED = { reference: "ESQ-KANB0001", attorney: 1, firm: 1 };
const DELIVERING = { reference: "ESQ-KANB0002", attorney: 4, firm: 3 };
const DELIVERED = { reference: "ESQ-KANB0003", attorney: 5, firm: 4 };
const MISSED_COMMENT = "I didn’t realize two files were skipped until I checked the results myself.";
const MISSED_TITLE = "I didn’t realize two files were skipped until I checked the…";
const REASON = "Kestrel-reason: the omitted amendment may change the delivery deadline.";
const words = WORD_REPORTS.map((report) => report.reference);
const COLUMNS = ["Urgent", "Needs decision", "Declined", "Backlog", "To do", "In progress", "Done"];

const id = (prefix: string, n: number) => `${prefix}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Starts from the reports as they arrive: nothing grouped, placed, voted for,
 * flagged or archived. Every other report in the test database is archived
 * for the length of this file, so the board holds exactly the fourteen written
 * here, and restored afterwards.
 */
async function resetBoard(): Promise<void> {
  await withDatabase(async (client) => {
    await client.query("delete from work_item_placements");
    await client.query("delete from work_item_rankings");
    await client.query("delete from linear_drafts");
    await client.query("delete from report_groupings");
    await client.query("delete from group_proposals");
    await client.query("delete from feedback_groups");
    for (const table of ["escalations", "internal_upvotes"]) {
      await client.query(
        `delete from ${table} where report_id in (select id from reports where reference like 'ESQ-KANB%' or reference like 'ESQ-W0RD%')`,
      );
    }
    await client.query("delete from reports where reference like 'ESQ-W0RD%'");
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
    await client.query(
      `update reports set archived_at = null, potential_urgency = false, urgency_reviewed = false
        where reference like 'ESQ-KANB%' or reference like 'ESQ-W0RD%'`,
    );
    const hidden = await client.query<{ reference: string }>(
      `update reports set archived_at = now()
        where archived_at is null and reference not like 'ESQ-KANB%' and reference not like 'ESQ-W0RD%'
        returning reference`,
    );
    archivedHere.push(...hidden.rows.map((row) => row.reference));
  });
}

/** The reports of other checks that this one archived to have the board to itself. */
const archivedHere: string[] = [];

test.afterAll(async () => {
  await withDatabase((client) =>
    client.query("update reports set archived_at = null where reference = any($1)", [archivedHere]),
  );
});

/** A triager's approved feedback group holding exactly these reports; its work item key. */
async function approveGroup(title: string, members: readonly string[]): Promise<string> {
  return withDatabase(async (client) => {
    const created = await client.query<{ id: string }>(
      `insert into feedback_groups (title, status, approved_by, approved_at)
       values ($1, 'approved', 'triager', now()) returning id`,
      [title],
    );
    const groupId = created.rows[0]?.id as string;
    await client.query(
      `insert into report_groupings (report_id, group_id, origin, decided_by)
       select id, $1, 'manual', 'triager' from reports where reference = any($2)`,
      [groupId, members],
    );
    return `group:${groupId}`;
  });
}

interface ApiItem {
  key: string;
  title: string;
  lane: string;
  draft: boolean;
  counts: { reports: number; firms: number; monthlyRecurringRevenueCents: number };
  urgent: boolean;
  aiFlagged?: boolean;
  internalUpvotes: number;
  hasVoted?: boolean;
}

async function apiBoard(page: Page): Promise<ApiItem[]> {
  const response = await page.request.get("/api/kanban");
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: ApiItem[] }).items;
}

const staff = (page: Page, data: object) => page.request.post("/api/staff", { data });
const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const item = (page: Page, key: string) => page.locator(`[data-testid="work-item"][data-key="${key}"]`);
const keysIn = (page: Page, name: string) =>
  lane(page, name)
    .getByTestId("work-item")
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-key") as string));
const move = (page: Page, key: string, to: string) =>
  item(page, key).dragTo(lane(page, to));

async function openBoard(page: Page, search = ""): Promise<void> {
  await page.goto(`/kanban${search}`);
  await expect(page.getByTestId("kanban")).toBeVisible();
}

const missed = `report:${MISSED.reference}`;
const delivering = `report:${DELIVERING.reference}`;
const delivered = `report:${DELIVERED.reference}`;

test("an attorney gets none of the board, and staff find every report on it in seven columns before anything is triaged", async ({
  page,
}) => {
  await resetBoard();
  await enterEsquire(page);

  // An attorney gets none of it: no page, no data, no move, no vote.
  expect((await page.request.get("/api/kanban")).status()).toBe(403);
  expect(
    (await page.request.post("/api/kanban/placements", { data: { item: missed, lane: "not_now" } })).status(),
  ).toBe(403);
  expect((await staff(page, { type: "stage", key: missed, lane: "not_now" })).status()).toBe(403);
  expect((await staff(page, { type: "vote", key: missed, voted: true })).status()).toBe(403);
  await page.goto("/kanban");
  await expect(page.getByText("In Stride is for triage and product staff.")).toBeVisible();
  await expect(page.getByTestId("kanban")).toHaveCount(0);
  expect(await queryDatabase("select 1 from work_item_placements")).toEqual([]);
  // Other browser flows retain their own votes. Check the exact report the attorney tried to vote on.
  expect(await queryDatabase(
    "select 1 from internal_upvotes v join reports r on r.id = v.report_id where r.reference = $1",
    [MISSED.reference],
  )).toEqual([]);

  // Either staff role finds the seven columns in order, and every report already a card.
  for (const persona of ["Product owner", "Triager"] as const) {
    await actAs(page, persona);
    await openBoard(page);
    await expect(page.getByRole("heading", { name: "Kanban", level: 1 })).toBeVisible();
    expect(await page.getByTestId("board-lane").evaluateAll((lanes) => lanes.map((each) => each.getAttribute("aria-label")))).toEqual(
      COLUMNS,
    );
    await expect(page.getByTestId("work-item")).toHaveCount(14);
    await expect(lane(page, "Needs decision").getByTestId("work-item")).toHaveCount(14);
    await expect(page.getByTestId("board-summary")).toHaveText("14 items · 14 reports");
    for (const name of COLUMNS.filter((column) => column !== "Needs decision")) {
      await expect(lane(page, name)).toContainText("No items");
    }
  }

  // A single report's card: titled by the attorney's own words, cut at a word, with its firm and reference.
  await expect(item(page, missed).getByTestId("work-item-title")).toHaveText(MISSED_TITLE);
  await expect(item(page, missed).getByTestId("work-item-demand")).toContainText(`Northline Legal · ${MISSED.reference}`);
  await expect(item(page, missed).getByTestId("work-item-title")).toHaveAttribute(
    "href",
    new RegExp(`^/inbox/${MISSED.reference}`),
  );

  // Approved groups collapse: nine reports and two become two cards, with their own figures.
  const headings = await approveGroup(HEADINGS, words.slice(0, 9));
  const blocked = await approveGroup(BLOCKED, words.slice(9));
  await openBoard(page);
  await expect(page.getByTestId("work-item")).toHaveCount(5);
  await expect(page.getByTestId("board-summary")).toHaveText("5 items · 14 reports");
  await expect(item(page, headings)).toHaveAttribute("data-kind", "group");
  await expect(item(page, headings).getByTestId("work-item-title")).toHaveText(HEADINGS);
  await expect(item(page, headings).getByTestId("work-item-demand")).toContainText("9 reports · 8 firms");
  await expect(item(page, blocked).getByTestId("work-item-demand")).toContainText("2 reports · 2 firms");
  // Revenue is counted once per firm; the card shows it only while the Revenue profile is previewed.
  const figures = await apiBoard(page);
  expect(figures.find((entry) => entry.key === headings)?.counts).toEqual({
    reports: 9,
    firms: 8,
    monthlyRecurringRevenueCents: 4_000_00,
  });
  expect(figures.find((entry) => entry.key === blocked)?.counts).toEqual({
    reports: 2,
    firms: 2,
    monthlyRecurringRevenueCents: 30_000_00,
  });
  await expect(item(page, headings).getByTestId("work-item-revenue")).toHaveCount(0);
  await expect(item(page, headings).getByTestId("work-item-title")).toHaveAttribute(
    "href",
    new RegExp(`^/inbox\\?group=${headings.slice("group:".length)}`),
  );

  // At phone width the columns scroll sideways inside the board; the page itself never does.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(lane(page, "Urgent")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
  const sideways = await page.getByTestId("board-lanes").evaluate((board) => board.scrollWidth - board.clientWidth);
  expect(sideways).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Later columns" }).click();
  await expect.poll(() => page.getByTestId("board-lanes").evaluate((board) => board.scrollLeft)).toBeGreaterThan(0);
});

test("cards stay still on hover and open from the whole surface, including on a phone", async ({ page }) => {
  await resetBoard();
  const group = await approveGroup(HEADINGS, words.slice(0, 9));
  await enterEsquire(page);
  await actAs(page, "Triager");
  await openBoard(page);
  const report = item(page, missed);
  await report.scrollIntoViewIfNeeded();
  const height = await report.evaluate((card) => card.getBoundingClientRect().height);
  await report.hover();
  await expect(page.getByTestId("work-item").locator("select")).toHaveCount(0);
  expect(await report.evaluate((card) => card.getBoundingClientRect().height)).toBe(height);
  await report.getByTestId("work-item-upvotes").click();
  await expect(report.getByTestId("work-item-upvotes")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/kanban$/);

  // Click the padding outside the title, then change stage from the report.
  await report.click({ position: { x: 6, y: 6 } });
  await expect(page.getByTestId("triage-card-reference")).toHaveText(MISSED.reference);
  const stage = page.getByRole("combobox", { name: "Stage" });
  await stage.selectOption({ label: "Urgent" });
  await expect(stage).toHaveValue("urgent");
  await page.getByRole("link", { name: "Back to Kanban" }).click();
  await expect(report.getByTestId("work-item-urgent")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  // The badge and metadata are also part of the native link's hit area.
  for (const target of [report.getByTestId("work-item-urgent"), report.getByTestId("work-item-demand")]) {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId("triage-card-reference")).toHaveText(MISSED.reference);
    await page.getByRole("link", { name: "Back to Kanban" }).click();
  }
  await item(page, group).click({ position: { x: 6, y: 6 } });
  await expect(page.getByRole("heading", { name: HEADINGS, exact: true })).toBeVisible();
  await stage.selectOption({ label: "Declined" });
  await expect(stage).toHaveValue("not_now");
  await page.getByRole("button", { name: "Back to Kanban" }).click();
  await expect(lane(page, "Declined").locator(`[data-key="${group}"]`)).toHaveCount(1);
});

test("an AI flag and confirmed urgency look different, and staff put a card in Urgent or clear it from the board", async ({
  page,
}) => {
  await resetBoard();
  const headings = await approveGroup(HEADINGS, words.slice(0, 9));
  await enterEsquire(page);
  await actAs(page, "Triager");

  // AI flags one report inside the group and one that stands alone; nobody has confirmed either.
  await withDatabase((client) =>
    client.query("update reports set potential_urgency = true where reference = any($1)", [[words[1], DELIVERING.reference]]),
  );
  await openBoard(page);
  expect(await keysIn(page, "Urgent")).toHaveLength(2);
  for (const key of [headings, delivering]) {
    await expect(lane(page, "Urgent").locator(`[data-key="${key}"]`)).toBeVisible();
    await expect(item(page, key).getByTestId("work-item-ai-flagged")).toHaveText("AI flagged");
    await expect(item(page, key).getByTestId("work-item-urgent")).toHaveCount(0);
  }
  await expect(item(page, missed).getByTestId("work-item-ai-flagged")).toHaveCount(0);
  expect((await apiBoard(page)).find((entry) => entry.key === delivering)).toMatchObject({ aiFlagged: true, urgent: false });

  // A staff member confirms urgency on a third, with a reason: it joins Urgent with the other badge.
  expect((await staff(page, { type: "urgency", key: missed, urgent: true, reason: REASON })).status()).toBe(204);
  await openBoard(page);
  await expect(lane(page, "Urgent").locator(`[data-key="${missed}"]`)).toBeVisible();
  await expect(item(page, missed).getByTestId("work-item-urgent")).toHaveText("Urgent");
  await expect(item(page, missed).getByTestId("work-item-ai-flagged")).toHaveCount(0);
  // The two badges never look alike: the flag is dashed, confirmed urgency is not, and their colours differ.
  const look = (testId: string) =>
    page
      .getByTestId(testId)
      .first()
      .evaluate((badge) => {
        const style = getComputedStyle(badge);
        return { border: style.borderTopStyle, colour: style.color, background: style.backgroundColor };
      });
  const [flag, confirmed] = [await look("work-item-ai-flagged"), await look("work-item-urgent")];
  expect(flag.border).toBe("dashed");
  expect(confirmed.border).toBe("solid");
  expect(flag.colour).not.toBe(confirmed.colour);
  expect(flag.background).not.toBe(confirmed.background);
  // The card carries only the fact; the reason is nowhere on the board.
  await expect(page.getByTestId("kanban")).not.toContainText("Kestrel-reason");

  // Sorting by urgency lists confirmed before flagged.
  await page.getByTestId("board-sort").selectOption({ label: "Urgency" });
  expect((await keysIn(page, "Urgent"))[0]).toBe(missed);
  await expect(page).toHaveURL(/sort=urgency/);
  await page.getByTestId("board-sort").selectOption({ label: "Newest" });

  // Clearing from the board: moving the flagged card to Needs decision settles the flag.
  await move(page, delivering, "Needs decision");
  await expect(lane(page, "Needs decision").locator(`[data-key="${delivering}"]`)).toBeVisible();
  await expect(item(page, delivering).getByTestId("work-item-ai-flagged")).toHaveCount(0);
  expect(
    await queryDatabase("select potential_urgency, urgency_reviewed from reports where reference = $1", [DELIVERING.reference]),
  ).toEqual([{ potential_urgency: false, urgency_reviewed: true }]);

  // Dragging a plain card to Urgent confirms urgency there, for the other staff role too.
  const calm = `report:${DELIVERED.reference}`;
  await expect(lane(page, "Needs decision").locator(`[data-key="${calm}"]`)).toBeVisible();
  await move(page, calm, "Urgent");
  await expect(lane(page, "Urgent").locator(`[data-key="${calm}"]`)).toBeVisible();
  await expect(item(page, calm).getByTestId("work-item-urgent")).toHaveText("Urgent");
  await actAs(page, "Product owner");
  await openBoard(page);
  await expect(lane(page, "Urgent").locator(`[data-key="${calm}"]`)).toBeVisible();
  await expect(item(page, calm).getByTestId("work-item-urgent")).toHaveText("Urgent");

  // And the product owner clears it again: back to Needs decision with no badge and no escalation left.
  await move(page, calm, "Needs decision");
  await expect(lane(page, "Needs decision").locator(`[data-key="${calm}"]`)).toBeVisible();
  await expect(item(page, calm).getByTestId("work-item-urgent")).toHaveCount(0);
  expect(
    await queryDatabase(
      "select 1 from escalations e join reports r on r.id = e.report_id where r.reference = $1",
      [DELIVERED.reference],
    ),
  ).toEqual([]);
});

test("either staff role declines, drafts and discards on the board; delivery lanes cannot be moved; both roles see the same", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetBoard();
  const headings = await approveGroup(HEADINGS, words.slice(0, 9));
  const blocked = await approveGroup(BLOCKED, words.slice(9));
  await enterEsquire(page);

  // The triager declines a group: saved at once, with an Undo.
  await actAs(page, "Triager");
  await openBoard(page);
  await move(page, blocked, "Declined");
  await expect(lane(page, "Declined").locator(`[data-key="${blocked}"]`)).toBeVisible();
  await expect(page.getByTestId("board-help")).toContainText("Declined. Nothing was sent on.");
  expect(await queryDatabase("select saved_lane, draft_lane, placed_by from work_item_placements")).toEqual([
    { saved_lane: "not_now", draft_lane: null, placed_by: "triager" },
  ]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(lane(page, "Needs decision").locator(`[data-key="${blocked}"]`)).toBeVisible();
  expect(await queryDatabase("select 1 from work_item_placements")).toEqual([]);
  await move(page, blocked, "Declined");
  await expect(lane(page, "Declined").locator(`[data-key="${blocked}"]`)).toBeVisible();

  // Dragging to To do stages a draft: marked as not confirmed, with the saved lane unchanged.
  // On a window wide enough to show both columns at once: a board that scrolls sideways between
  // pressing the card and moving it would put another card under the pointer.
  await page.setViewportSize({ width: 2000, height: 1000 });
  await expect(lane(page, "To do")).toBeInViewport({ ratio: 1 });
  await expect(item(page, headings)).toBeInViewport({ ratio: 1 });
  await item(page, headings).dragTo(lane(page, "To do"));
  await expect(lane(page, "To do").locator(`[data-key="${headings}"]`)).toHaveAttribute("data-draft", "true");
  await expect(item(page, headings).getByTestId("work-item-origin")).toHaveText("Draft · To do · Not confirmed");
  await expect(page.getByTestId("review-button")).toHaveText("Review changes (1)");
  expect((await apiBoard(page)).find((entry) => entry.key === headings)).toMatchObject({ lane: "to_do", draft: true });

  // A report nobody has triaged is staged the same way.
  await move(page, missed, "Backlog");
  await expect(lane(page, "Backlog").locator(`[data-key="${missed}"]`)).toHaveAttribute("data-draft", "true");

  // Two items moved on by delivery status (as a linked Linear issue does): In progress and Done.
  for (const key of [delivering, delivered]) {
    expect((await staff(page, { type: "stage", key, lane: "backlog" })).status()).toBe(204);
  }
  await queryDatabase(
    `update work_item_placements p set saved_lane = case r.reference when $1 then 'in_progress' else 'completed' end::placement_lane,
            draft_lane = null
       from reports r where r.id = p.report_id and r.reference in ($1, $2)`,
    [DELIVERING.reference, DELIVERED.reference],
  );
  await openBoard(page);
  await expect(lane(page, "In progress").locator(`[data-key="${delivering}"]`)).toBeVisible();
  await expect(lane(page, "Done").locator(`[data-key="${delivered}"]`)).toBeVisible();
  // Work that follows delivery status offers no destination and refuses a move.
  for (const key of [delivering, delivered]) {
    await expect(item(page, key).getByTestId("work-item-locked")).toHaveText("Follows delivery status");
    await expect(item(page, key)).toHaveAttribute("draggable", "false");
  }
  expect((await staff(page, { type: "stage", key: delivering, lane: "not_now" })).status()).toBe(409);
  expect(
    (await page.request.post("/api/kanban/placements", { data: { item: delivering, lane: "not_now" } })).status(),
  ).toBe(409);
  await expect(page.getByTestId("board-summary")).toHaveText("5 items · 14 reports");

  // The product owner is given the same board, drafts included, and can discard them.
  const triagers = await apiBoard(page);
  await actAs(page, "Product owner");
  await openBoard(page);
  const owners = await apiBoard(page);
  const comparable = (items: readonly ApiItem[]) => items.map(({ key, lane: at, draft }) => ({ key, lane: at, draft }));
  expect(comparable(owners)).toEqual(comparable(triagers));
  await expect(lane(page, "To do").locator(`[data-key="${headings}"]`)).toHaveAttribute("data-draft", "true");
  await expect(lane(page, "Backlog").locator(`[data-key="${missed}"]`)).toHaveAttribute("data-draft", "true");
  await page.getByRole("button", { name: "Discard drafts" }).click();
  await expect(lane(page, "Needs decision").locator(`[data-key="${headings}"]`)).toBeVisible();
  await expect(lane(page, "Needs decision").locator(`[data-key="${missed}"]`)).toBeVisible();
  await expect(page.locator("[data-draft]")).toHaveCount(0);
  // What was saved is untouched by discarding drafts.
  await expect(lane(page, "Declined").locator(`[data-key="${blocked}"]`)).toBeVisible();
  await expect(lane(page, "In progress").locator(`[data-key="${delivering}"]`)).toBeVisible();
  await expect(lane(page, "Done").locator(`[data-key="${delivered}"]`)).toBeVisible();
});

test("staff vote on a report and on a group, each counted once, sort by votes, and search and filter the board", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetBoard();
  const headings = await approveGroup(HEADINGS, words.slice(0, 9));
  const blocked = await approveGroup(BLOCKED, words.slice(9));
  await enterEsquire(page);
  await actAs(page, "Triager");
  await openBoard(page);
  const votes = (key: string) => item(page, key).getByTestId("work-item-upvotes");
  const before = await page.getByTestId("work-item-demand").allTextContents();

  // The triager votes for a single report, for the group itself, and for one of the group's reports.
  await expect(votes(missed)).toHaveAttribute("aria-pressed", "false");
  await votes(missed).click();
  await expect(votes(missed)).toHaveAttribute("aria-pressed", "true");
  await expect(votes(missed)).toHaveText("1");
  await votes(headings).click();
  await expect(votes(headings)).toHaveAttribute("aria-pressed", "true");
  await expect(votes(headings)).toHaveText("1");
  expect((await staff(page, { type: "vote", key: `report:${words[0]}`, voted: true })).status()).toBe(204);
  await openBoard(page);
  // One staff member is one supporter of the group, however many of its reports they voted for.
  await expect(votes(headings)).toHaveText("1");

  // The product owner's votes are their own: nothing is marked until they vote, and counts add up.
  await actAs(page, "Product owner");
  await openBoard(page);
  await expect(votes(missed)).toHaveAttribute("aria-pressed", "false");
  await expect(votes(headings)).toHaveAttribute("aria-pressed", "false");
  await expect(votes(headings)).toHaveText("1");
  await votes(headings).click();
  await expect(votes(headings)).toHaveText("2");
  await expect(votes(headings)).toHaveAttribute("aria-pressed", "true");
  const counted = await apiBoard(page);
  expect(counted.find((entry) => entry.key === headings)).toMatchObject({ internalUpvotes: 2, hasVoted: true });
  expect(counted.find((entry) => entry.key === missed)).toMatchObject({ internalUpvotes: 1, hasVoted: false });
  expect(counted.find((entry) => entry.key === blocked)).toMatchObject({ internalUpvotes: 0 });
  // Votes are staff support only: no report, firm or revenue figure moved, and no lane.
  expect(await page.getByTestId("work-item-demand").allTextContents()).toEqual(before);
  expect(counted.every((entry) => entry.lane === "needs_decision")).toBe(true);

  // Most votes first, with ties in one fixed order that a reload does not change.
  await page.getByTestId("board-sort").selectOption({ label: "Most votes" });
  await expect(page.getByTestId("board-sort-note")).toContainText("staff support");
  const sorted = await keysIn(page, "Needs decision");
  expect(sorted.slice(0, 2)).toEqual([headings, missed]);
  await expect(page).toHaveURL(/\/kanban\?sort=votes$/);
  await page.reload();
  await expect(page.getByTestId("board-sort")).toHaveValue("votes");
  expect(await keysIn(page, "Needs decision")).toEqual(sorted);
  // Sorting saved nothing.
  expect(await queryDatabase("select 1 from work_item_placements")).toEqual([]);
  expect(await queryDatabase("select 1 from work_item_rankings")).toEqual([]);

  // A vote can be taken back where it was cast.
  await votes(headings).click();
  await expect(votes(headings)).toHaveText("1");
  await expect(votes(headings)).toHaveAttribute("aria-pressed", "false");
  await page.getByTestId("board-sort").selectOption({ label: "Newest" });
  await expect(page).toHaveURL(/\/kanban$/);

  // Search matches titles, firms and references, and is kept in the address.
  await page.getByLabel("Search the board").fill("word");
  await expect(page.getByTestId("work-item")).toHaveCount(2);
  await expect(page).toHaveURL(/\/kanban\?q=word$/);
  await expect(page.getByTestId("board-summary")).toHaveText("2 items · 11 reports");
  await page.getByLabel("Search the board").fill(MISSED.reference);
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(item(page, missed)).toBeVisible();
  await page.getByLabel("Search the board").fill("no such thing anywhere");
  await expect(page.getByTestId("board-no-match")).toBeVisible();
  await page.getByRole("button", { name: /^Clear filters/ }).click();
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByLabel("Search the board")).toHaveValue("");
  await expect(page.getByTestId("work-item")).toHaveCount(5);

  // A link to one feedback group filters the board to it; an unknown group filters nothing.
  await openBoard(page, `?group=${headings.slice("group:".length)}`);
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(page.getByTestId("board-filter")).toContainText(HEADINGS);
  for (const unknown of ["0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e", "nonsense"]) {
    await openBoard(page, `?group=${unknown}`);
    await expect(page.getByTestId("work-item")).toHaveCount(5);
  }
  // An old board link to a report lands on the report in the Inbox.
  await page.goto(`/kanban?report=${MISSED.reference}`);
  await expect(page).toHaveURL(new RegExp(`/inbox/${MISSED.reference}`));
});
