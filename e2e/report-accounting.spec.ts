import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// Every active report is on the board, once: run against the actual app with
// the eleven Word reports seeded raw. A report is a card of its own from the
// moment it arrives; approving a group collapses its members into one card;
// archiving takes work off the board. Groups are approved and reports
// archived straight in the test database here, so this covers what the board
// shows for that state, not the Inbox screens that produce it.

const HEADINGS = "Word lost heading styles";
const BLOCKED = "Export never produced a file";
const words = WORD_REPORTS.map((report) => report.reference);
/** Hale Law's report, the one left out of the headings group. */
const HELD = words[2] as string;
const HEADING_MEMBERS = words.slice(0, 9).filter((reference) => reference !== HELD);
const BLOCKED_MEMBERS = words.slice(9);

async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Starts with nothing decided: no groups, no proposals, no placements, the Word reports raw. */
async function resetToRawWordReports(): Promise<void> {
  await withDatabase(async (client) => {
    await client.query("delete from work_item_placements");
    await client.query("delete from report_groupings");
    await client.query("delete from group_proposals");
    await client.query("delete from feedback_groups");
    await client.query("delete from reports where reference like 'ESQ-W0RD%'");
    await seedWordReports(client, {});
  });
}

/** A triager's approved feedback group holding exactly these reports. */
async function approveGroup(title: string, members: readonly string[]): Promise<void> {
  await withDatabase(async (client) => {
    const created = await client.query<{ id: string }>(
      `insert into feedback_groups (title, status, approved_by, approved_at)
       values ($1, 'approved', 'triager', now()) returning id`,
      [title],
    );
    await client.query(
      `insert into report_groupings (report_id, group_id, origin, decided_by)
       select id, $1, 'manual', 'triager' from reports where reference = any($2)`,
      [created.rows[0]?.id, members],
    );
  });
}

interface ApiItem {
  key: string;
  kind: "group" | "report";
  lane: string;
  counts: { reports: number; firms: number };
  reports: { reference: string }[];
}

async function apiBoard(page: Page): Promise<ApiItem[]> {
  const response = await page.request.get("/api/kanban");
  expect(response.status()).toBe(200);
  const items = ((await response.json()) as { items: ApiItem[] }).items;
  // Each item's count is the reports it lists, and no report is listed twice.
  for (const item of items) expect(item.counts.reports).toBe(item.reports.length);
  const references = items.flatMap((item) => item.reports.map((report) => report.reference));
  expect(references.length).toBe(new Set(references).size);
  return items;
}

const wordsOf = (items: readonly ApiItem[]) =>
  items.flatMap((item) => item.reports.map((report) => report.reference)).filter((reference) => words.includes(reference));

/** The cards that hold a Word report: each card is marked with its first report. */
const wordCards = (page: Page) => page.locator("[data-testid='work-item'][data-report^='ESQ-W0RD']");
const card = (page: Page, key: string) => page.locator(`[data-testid="work-item"][data-key="${key}"]`);

async function openBoard(page: Page): Promise<void> {
  await page.goto("/kanban");
  await expect(page.getByTestId("kanban")).toBeVisible();
  // The line beside the heading counts what the board shows.
  const items = await apiBoard(page);
  const reports = items.reduce((sum, item) => sum + item.counts.reports, 0);
  await expect(page.getByTestId("board-summary")).toHaveText(
    `${items.length} ${items.length === 1 ? "item" : "items"} · ${reports} ${reports === 1 ? "report" : "reports"}`,
  );
  await expect(page.getByTestId("work-item")).toHaveCount(items.length);
}

test("each seeded report is a card at once, an approved group collapses to one card, and every report stays on the board once", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await resetToRawWordReports();
  await enterEsquire(page);

  // Seeded raw, nothing approved: each of the eleven is already a card that needs a decision.
  await actAs(page, "Product owner");
  await openBoard(page);
  await expect(wordCards(page)).toHaveCount(11);
  await expect(page.getByRole("region", { name: "Needs decision", exact: true }).locator("[data-report^='ESQ-W0RD']")).toHaveCount(11);
  for (const reference of words) {
    await expect(card(page, `report:${reference}`)).toHaveAttribute("data-kind", "report");
  }
  let items = await apiBoard(page);
  expect([...wordsOf(items)].sort()).toEqual([...words].sort());
  // Such a card is actionable as it stands: it has a destination to choose and leads to its report.
  const held = card(page, `report:${HELD}`);
  await expect(held.getByTestId("work-item-move")).toBeEnabled();
  await expect(held.getByTestId("work-item-title")).toHaveAttribute("href", new RegExp(`^/inbox/${HELD}`));
  await expect(held.getByTestId("work-item-demand")).toContainText(`Hale Law · ${HELD}`);

  // One group approved, one report left out of it: eight collapse into one card, three stay their own.
  await approveGroup(HEADINGS, HEADING_MEMBERS);
  await openBoard(page);
  await expect(wordCards(page)).toHaveCount(4);
  const headings = page.getByTestId("work-item").filter({ hasText: HEADINGS });
  await expect(headings).toHaveCount(1);
  await expect(headings).toHaveAttribute("data-kind", "group");
  // Bell & Reed sent two and counts once.
  await expect(headings.getByTestId("work-item-demand")).toContainText("8 reports · 7 firms");
  await expect(headings.getByTestId("work-item-title")).toHaveAttribute("href", /^\/inbox\?group=/);
  for (const reference of HEADING_MEMBERS) await expect(card(page, `report:${reference}`)).toHaveCount(0);
  for (const reference of [HELD, ...BLOCKED_MEMBERS]) await expect(card(page, `report:${reference}`)).toHaveCount(1);
  items = await apiBoard(page);
  expect([...wordsOf(items)].sort()).toEqual([...words].sort());
  expect(items.find((item) => item.kind === "group")?.reports.map((report) => report.reference)).toEqual(HEADING_MEMBERS);

  // Both groups approved: two group cards and the report that belongs to neither.
  await approveGroup(BLOCKED, BLOCKED_MEMBERS);
  await openBoard(page);
  await expect(wordCards(page)).toHaveCount(3);
  await expect(page.getByTestId("work-item").filter({ hasText: BLOCKED }).getByTestId("work-item-demand")).toContainText(
    "2 reports · 2 firms",
  );
  await expect(card(page, `report:${HELD}`)).toHaveCount(1);
  const owners = await apiBoard(page);
  expect([...wordsOf(owners)].sort()).toEqual([...words].sort());

  // The triager is given the same cards and the same reports.
  await actAs(page, "Triager");
  await openBoard(page);
  await expect(wordCards(page)).toHaveCount(3);
  const triagers = await apiBoard(page);
  const comparable = (list: readonly ApiItem[]) =>
    list.map((item) => ({ key: item.key, lane: item.lane, counts: item.counts, reports: item.reports.map((report) => report.reference) }));
  expect(comparable(triagers)).toEqual(comparable(owners));

  // Archived work leaves the board, and comes back when it is restored.
  await withDatabase((client) => client.query("update reports set archived_at = now() where reference = $1", [HELD]));
  await openBoard(page);
  await expect(card(page, `report:${HELD}`)).toHaveCount(0);
  await expect(wordCards(page)).toHaveCount(2);
  expect(wordsOf(await apiBoard(page))).not.toContain(HELD);
  await withDatabase((client) => client.query("update reports set archived_at = null where reference = $1", [HELD]));
  await openBoard(page);
  await expect(card(page, `report:${HELD}`)).toHaveCount(1);
  expect([...wordsOf(await apiBoard(page))].sort()).toEqual([...words].sort());
});
