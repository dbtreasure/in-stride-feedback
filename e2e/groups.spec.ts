import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, enterEsquire, queryDatabase, scriptGrouper } from "./support/app";
import { e2eDatabaseUrl } from "./support/env.mjs";

// Feedback group proposals and approval, run against the actual app with the
// eleven raw Word reports seeded and the fake grouping model
// (lib/ai/fake-grouper.ts) sorting them by scripted rules. This shows that
// proposals are held apart, that excluding and approving count correctly and
// that every original stays reachable. Nothing here is evidence of how the
// real model groups a report.

const HEADINGS = "Word lost heading styles";
const BLOCKED = "Export never produced a file";
const references = WORD_REPORTS.map((report) => report.reference);
/** Hale Law's report, the one the triager holds back. */
const HELD = references[2] as string;

async function seedRawWordReports(): Promise<void> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await seedWordReports(client, {});
  } finally {
    await client.end();
  }
}

const group = (page: Page, title: string) =>
  page.getByTestId("review-group").filter({ has: page.getByRole("heading", { name: title }) });

const row = (page: Page, reference: string) =>
  page.locator(`[data-testid="group-row"][data-reference="${reference}"]`);

async function membership(title: string) {
  return queryDatabase<{ reports: number; firms: number }>(
    `select count(*)::int as reports, count(distinct r.firm_id)::int as firms
       from report_groupings m
       join feedback_groups g on g.id = m.group_id
       join reports r on r.id = m.report_id
      where g.title = $1`,
    [title],
  );
}

/**
 * Screenshots of the review at desktop and narrow widths, kept with the run's
 * results for comparison with the approved design. Nothing may run off the
 * side of the screen at either width.
 */
async function capture(page: Page, name: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    // The design is light whatever the operating system prefers.
    await page.emulateMedia({ colorScheme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await page.getByTestId("group-review").boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      // The review scrolls inside the page, so the window is made tall enough to show all of it.
      const overflow = await page
        .locator(".group-review-page")
        .evaluate((main) => main.scrollHeight - main.clientHeight);
      await page.setViewportSize({ width, height: 900 + Math.max(0, overflow) });
      await page.screenshot({
        path: `e2e/.results/group-screens/actual-${name}-${width}-${colorScheme}.png`,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.afterEach(async ({ page }) => {
  // Leave the fake proposing that every report stand alone, with no call held.
  await scriptGrouper(page, { release: true });
});

test("a triager holds one report back, approves each group, and every original still opens", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await enterEsquire(page);
  const rules = [
    {
      commentIncludes: ["heading", "outline", "section titles", "navigation pane"],
      step: { group: HEADINGS, reason: "Scripted: mentions lost headings.", duplicateOfSameFirm: true },
    },
    {
      commentIncludes: ["never get the file", "download never starts"],
      step: { group: BLOCKED, reason: "Scripted: the file never arrives." },
    },
  ];
  // The first answer is held, so the review can be seen while AI is still working.
  await scriptGrouper(page, { steps: [{ hold: true }], rules });

  // The missed-files report: sent by the attorney, about something else entirely.
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Terrible" }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  const missedFiles = await page.getByTestId("report-reference").innerText();

  // An attorney can reach none of the group review.
  expect((await page.request.get("/api/inbox/groups")).status()).toBe(403);
  expect(
    (await page.request.post(`/api/inbox/reports/${missedFiles}/grouping`, { data: { standAlone: true } }))
      .status(),
  ).toBe(403);
  await page.goto("/inbox/groups");
  await expect(page.getByText("In Stride is for triage and product staff.")).toBeVisible();
  await expect(page.getByTestId("group-review")).toHaveCount(0);

  // While AI has not answered, the review says so and proposes nothing for the report.
  await actAs(page, "Triager");
  await page.goto("/inbox/groups");
  await expect(page.getByTestId("group-review-waiting")).toContainText("AI is still working on 1 report.");
  await expect(row(page, missedFiles)).toHaveCount(0);
  await expect(page.locator(`[data-reference="${missedFiles}"]`)).toHaveCount(0);
  await capture(page, "pending");
  await scriptGrouper(page, { rules, release: true });

  await seedRawWordReports();
  await page.reload();

  // The real jobs run as the Inbox is used; the review fills in as they finish.
  const lost = group(page, HEADINGS);
  const stuck = group(page, BLOCKED);
  await expect(lost.getByTestId("group-row")).toHaveCount(9, { timeout: 60_000 });
  await expect(stuck.getByTestId("group-row")).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByTestId("group-review-waiting")).toHaveCount(0, { timeout: 60_000 });
  await expect
    .poll(
      async () =>
        (
          await queryDatabase<{ open: number }>(
            `select count(*)::int as open from jobs j join reports r on r.id = j.report_id
              where r.reference like 'ESQ-W0RD%' and j.state <> 'done'`,
          )
        )[0]?.open,
      { timeout: 60_000 },
    )
    .toBe(0);

  // Proposed, not joined: both groups await approval and nothing is in either.
  await expect(page.getByTestId("group-review-state")).toHaveText(/awaiting approval/i);
  await expect(lost.getByTestId("group-status")).toHaveText("Suggested by AI · Not approved");
  await expect(lost.getByTestId("group-counts")).toHaveText("9 reports · 8 firms");
  await expect(stuck.getByTestId("group-counts")).toHaveText("2 reports · 2 firms");
  expect(await membership(HEADINGS)).toEqual([{ reports: 0, firms: 0 }]);
  expect(await lost.getByTestId("group-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-reference")))).toEqual(references.slice(0, 9));
  // The missed-files report is in neither Word group.
  await expect(row(page, missedFiles)).toHaveCount(0);
  const alone = page.locator(`[data-testid="stand-alone-row"][data-reference="${missedFiles}"]`);
  await expect(alone).toHaveAttribute("data-state", "proposed");
  // Bell & Reed's second report is flagged as a likely duplicate of its first.
  await expect(row(page, references[1] as string)).toContainText(`Likely duplicate of ${references[0]}`);

  await capture(page, "before-approval");

  // The checkbox is its own control: unticking changes the counts and opens nothing.
  await lost.getByRole("checkbox", { name: `Include report ${HELD} from Hale Law` }).uncheck();
  await expect(page.getByTestId("report-overlay")).not.toBeVisible();
  await expect(lost.getByTestId("group-counts")).toHaveText("8 reports · 7 firms");
  await expect(page.getByTestId("review-held")).toHaveText(
    "1 held for individual review · All 11 originals preserved",
  );
  await expect(row(page, HELD)).toContainText("Held for review");

  await capture(page, "one-held-back");

  // Every original opens over the review and closes back at its row, with the
  // unsaved exclusion and the scroll position as they were.
  const overlay = page.getByTestId("report-overlay");
  for (const [index, report] of WORD_REPORTS.entries()) {
    const link = row(page, report.reference).getByTestId("group-row-link");
    await link.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => document.querySelector(".group-review-page")?.scrollTop);
    await link.click();
    await expect(overlay).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/inbox/groups\\?report=${report.reference}$`));
    await expect(overlay.getByTestId("triage-card-reference")).toHaveText(report.reference);
    await expect(overlay.getByTestId("triage-card-comment")).toHaveText(report.comment);
    await expect(overlay.getByTestId("overlay-grouping")).toContainText("Proposed by AI: Scripted:");
    if (report.reference === HELD) {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 900 });
          const box = await overlay.boundingBox();
          expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
          await page.screenshot({
            path: `e2e/.results/group-screens/actual-report-open-${width}-${colorScheme}.png`,
          });
        }
      }
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    // Close three ways in turn: the back link, Escape and the browser's Back.
    if (index % 3 === 0) await overlay.getByRole("button", { name: "← Feedback groups" }).click();
    else if (index % 3 === 1) await page.keyboard.press("Escape");
    else await page.goBack();
    await expect(overlay).not.toBeVisible();
    await expect(page).toHaveURL(/\/inbox\/groups$/);
    await expect(link).toBeFocused();
    expect(await page.evaluate(() => document.querySelector(".group-review-page")?.scrollTop)).toBe(scrolled);
    await expect(lost.getByRole("checkbox", { name: `Include report ${HELD} from Hale Law` })).not.toBeChecked();
  }
  // Each original also has its own triage card.
  for (const reference of references) {
    expect((await page.request.get(`/api/inbox/reports/${reference}`)).status()).toBe(200);
  }

  // Approve the group as reviewed.
  await lost.getByRole("button", { name: `Approve group: ${HEADINGS}` }).click();
  await expect(lost.getByTestId("group-status")).toHaveText("Approved group");
  await expect(lost.getByTestId("group-counts")).toHaveText("8 reports · 7 firms");
  expect(await membership(HEADINGS)).toEqual([{ reports: 8, firms: 7 }]);
  // The excluded report is still listed, held for review, and in no group.
  await expect(lost.getByTestId("group-row")).toHaveCount(9);
  await expect(row(page, HELD)).toHaveAttribute("data-state", "held");
  await expect(row(page, HELD)).toContainText("Held for review");
  await expect(row(page, references[0] as string)).toHaveAttribute("data-state", "member");
  // Its checkbox is put away with the decision, and comes back on request, still unticked.
  const heldBox = lost.getByRole("checkbox", { name: `Include report ${HELD} from Hale Law` });
  await expect(heldBox).toHaveCount(0);
  await lost.getByRole("button", { name: `Revisit grouping: ${HEADINGS}` }).click();
  await expect(heldBox).not.toBeChecked();
  await expect(lost.getByRole("button", { name: `Approve changes: ${HEADINGS}` })).toBeDisabled();
  await page.reload();
  await expect(heldBox).toHaveCount(0);
  // The other group is untouched until it is approved itself.
  await expect(stuck.getByTestId("group-status")).toHaveText("Suggested by AI · Not approved");
  expect(await membership(BLOCKED)).toEqual([{ reports: 0, firms: 0 }]);

  await stuck.getByRole("button", { name: `Approve group: ${BLOCKED}` }).click();
  await expect(stuck.getByTestId("group-status")).toHaveText("Approved group");
  await expect(stuck.getByTestId("group-counts")).toHaveText("2 reports · 2 firms");
  expect(await membership(BLOCKED)).toEqual([{ reports: 2, firms: 2 }]);

  await capture(page, "after-approval");

  // A report stands alone once the triager confirms it.
  await alone.getByRole("button", { name: `Confirm ${missedFiles} stands alone` }).click();
  await expect(alone).toHaveAttribute("data-state", "member");
  await capture(page, "all-decided");

  // It is all saved: a reload shows the same groups, counts and held report,
  // and a held original still opens.
  await page.reload();
  await expect(lost.getByTestId("group-counts")).toHaveText("8 reports · 7 firms");
  await expect(stuck.getByTestId("group-counts")).toHaveText("2 reports · 2 firms");
  await expect(row(page, HELD)).toHaveAttribute("data-state", "held");
  await expect(alone).toHaveAttribute("data-state", "member");
  await row(page, HELD).getByTestId("group-row-link").click();
  await expect(overlay.getByTestId("triage-card-firm")).toContainText("Hale Law");
  await expect(overlay.getByTestId("overlay-grouping")).toContainText("Held for review");
  await overlay.getByRole("button", { name: "Close report" }).click();

  // The product owner sees the same review; a link to an open report works on its own.
  await actAs(page, "Product owner");
  await page.goto(`/inbox/groups?report=${references[9]}`);
  await expect(overlay.getByTestId("triage-card-reference")).toHaveText(references[9] as string);
  await overlay.getByRole("button", { name: "Close report" }).click();
  await expect(page).toHaveURL(/\/inbox\/groups$/);
  await expect(stuck.getByTestId("group-counts")).toHaveText("2 reports · 2 firms");
});
