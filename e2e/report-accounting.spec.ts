import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, queryDatabase, scriptGrouper } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// Every seeded report is accounted for, once, on the board and in the group
// review as they are: run against the actual app with the eleven Word
// reports seeded raw and the fake grouping model sorting them by scripted
// rules. An empty board before approval means "all awaiting approval", and
// the group review shows where each report is. Nothing here is evidence of
// how the real model groups a report.

const HEADINGS = "Word lost heading styles";
const BLOCKED = "Export never produced a file";
const words = WORD_REPORTS.map((report) => report.reference);
/** Hale Law's report, the one the triager holds back. */
const HELD = words[2] as string;
const RULES = [
  {
    commentIncludes: ["heading", "outline", "section titles", "navigation pane"],
    step: { group: HEADINGS, reason: "Scripted: mentions lost headings." },
  },
  {
    commentIncludes: ["never get the file", "download never starts"],
    step: { group: BLOCKED, reason: "Scripted: the file never arrives." },
  },
];

/** Starts with nothing decided: no groups, no proposals, no placements, the Word reports raw. */
async function resetToRawWordReports(): Promise<void> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query("delete from work_item_placements");
    await client.query("delete from report_groupings");
    await client.query("delete from group_proposals");
    await client.query("delete from feedback_groups");
    await client.query("delete from reports where reference like 'ESQ-W0RD%'");
    await seedWordReports(client, {});
  } finally {
    await client.end();
  }
}

interface ApiItem {
  key: string;
  counts: { reports: number; firms: number };
  reports: { reference: string }[];
}

async function apiReports(page: Page): Promise<string[]> {
  const response = await page.request.get("/api/kanban");
  expect(response.status()).toBe(200);
  const items = ((await response.json()) as { items: ApiItem[] }).items;
  // Each item's count is the reports it lists.
  for (const item of items) expect(item.counts.reports).toBe(item.reports.length);
  return items.flatMap((item) => item.reports.map((report) => report.reference));
}

const group = (page: Page, title: string) =>
  page.getByTestId("review-group").filter({ has: page.getByRole("heading", { name: title }) });
const row = (page: Page, reference: string) =>
  page.locator(`[data-testid="group-row"][data-reference="${reference}"]`);
/** The Word reports the triager's board lists, in the order drawn. */
const wordRowsOnBoard = (page: Page) =>
  page
    .getByTestId("kanban")
    .locator("[data-report^='ESQ-W0RD']")
    .evaluateAll((rows) => rows.map((element) => element.getAttribute("data-report") as string));

test.afterEach(async ({ page }) => {
  await scriptGrouper(page, { release: true });
});

test("the eleven seeded reports are all awaiting approval while the board is empty, and each is on the board once after approval", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await resetToRawWordReports();
  await enterEsquire(page);
  await scriptGrouper(page, { rules: RULES });

  // Seeded raw: the board has no work items, for the product owner and the triager alike.
  await actAs(page, "Product owner");
  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByTestId("work-item")).toHaveCount(0);
  await expect(page.getByTestId("board-summary")).toHaveText("0 awaiting a decision");
  await expect(page.getByRole("region", { name: "Needs decision", exact: true })).toContainText("No work items yet.");
  expect(await apiReports(page)).toEqual([]);

  // The group review accounts for all eleven: nine and two, proposed, in two unapproved groups.
  await actAs(page, "Triager");
  await page.goto("/inbox/groups");
  const lost = group(page, HEADINGS);
  const stuck = group(page, BLOCKED);
  await expect(lost.getByTestId("group-row")).toHaveCount(9, { timeout: 90_000 });
  await expect(stuck.getByTestId("group-row")).toHaveCount(2, { timeout: 90_000 });
  const proposedRows = await page
    .locator("[data-testid='group-row'][data-reference^='ESQ-W0RD']")
    .evaluateAll((rows) => rows.map((element) => element.getAttribute("data-reference") as string));
  expect([...proposedRows].sort()).toEqual([...words].sort());
  await expect(lost.getByTestId("group-status")).toHaveText("Suggested by AI · Not approved");
  await expect(stuck.getByTestId("group-status")).toHaveText("Suggested by AI · Not approved");
  expect(await queryDatabase("select 1 from report_groupings")).toEqual([]);

  // So the board is still empty: not lost, all awaiting approval.
  await page.goto("/kanban");
  await expect(page.getByTestId("kanban")).toBeVisible();
  await expect(page.getByTestId("work-item")).toHaveCount(0);
  await expect(page.getByTestId("board-summary")).toHaveText("0 reports · 0 approved groups");
  expect(await wordRowsOnBoard(page)).toEqual([]);

  // Partly approved: the headings group, with Hale Law's report held back.
  await page.goto("/inbox/groups");
  await lost.getByRole("checkbox", { name: `Include report ${HELD} from Hale Law` }).uncheck();
  await lost.getByRole("button", { name: `Approve group: ${HEADINGS}` }).click();
  await expect(lost.getByTestId("group-status")).toHaveText("Approved group");
  await expect(row(page, HELD)).toContainText("Held for review");
  await page.goto("/kanban");
  await expect(page.getByTestId("work-item")).toHaveCount(1);
  await expect(page.getByTestId("work-item-demand")).toContainText("8 reports · 7 firms");
  await expect(page.getByTestId("board-summary")).toHaveText("8 reports · 1 approved group");
  const joined = words.slice(0, 9).filter((reference) => reference !== HELD);
  // Eight reports, each once. The held report and the unapproved group's two are not on the board.
  expect(await wordRowsOnBoard(page)).toEqual(joined);

  // Fully decided: the second group approved, and the held report left to stand alone.
  await page.goto("/inbox/groups");
  await stuck.getByRole("button", { name: `Approve group: ${BLOCKED}` }).click();
  await expect(stuck.getByTestId("group-status")).toHaveText("Approved group");
  expect((await page.request.post(`/api/inbox/reports/${HELD}/grouping`, { data: { standAlone: true } })).status()).toBe(200);
  await page.goto("/kanban");
  await expect(page.getByTestId("work-item")).toHaveCount(3);
  await expect(page.getByTestId("board-summary")).toHaveText("11 reports · 2 approved groups");
  const onBoard = await wordRowsOnBoard(page);
  expect(onBoard).toHaveLength(11);
  expect([...onBoard].sort()).toEqual([...words].sort());
  const triagers = await apiReports(page);
  expect([...triagers].sort()).toEqual([...words].sort());

  // The product owner is shown the same reports, each once.
  await actAs(page, "Product owner");
  await page.goto("/kanban");
  await expect(page.getByTestId("work-item")).toHaveCount(3);
  await expect(page.getByTestId("board-summary")).toHaveText("3 awaiting a decision");
  expect(await apiReports(page)).toEqual(triagers);
});
