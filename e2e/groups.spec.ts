import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../lib/demo/word-reports.mjs";
import { actAs, addTag, enterEsquire, queryDatabase, scriptGrouper, scriptTagger } from "./support/app";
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
  // Nothing is held yet: the exclusion is pending until the group is approved,
  // and the screen says so. A reload would tick the row again.
  await expect(page.getByTestId("review-held")).toHaveText(
    "0 held for individual review · 1 more will be held when you approve, not saved yet · All 11 originals preserved",
  );
  await expect(row(page, HELD)).toContainText("Will be held when you approve · Not saved yet");
  await expect(row(page, HELD)).not.toContainText("Held for review");
  await expect(row(page, HELD)).toHaveAttribute("data-state", "proposed");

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
  // The approved group says so in sight while the other still awaits review,
  // and its title opens it on the board.
  await expect(lost.getByTestId("group-approved")).toBeVisible();
  await expect(stuck.getByTestId("group-approved")).toHaveCount(0);
  await expect(page.getByTestId("group-review-state")).toHaveText(
    "Suggested grouping · Awaiting approval · 1 group approved",
  );
  const [approvedGroup] = await queryDatabase<{ id: string }>(
    "select id from feedback_groups where title = $1",
    [HEADINGS],
  );
  await expect(lost.getByRole("heading").getByRole("link", { name: HEADINGS })).toHaveAttribute(
    "href",
    `/kanban?group=${approvedGroup?.id}`,
  );
  await expect(stuck.getByRole("heading").getByRole("link")).toHaveCount(0);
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

for (const width of [1280, 390]) {
  test(`from the Inbox at ${width} wide a triager finds the suggested group, reviews its urgent report in full, approves it and finds it again`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await enterEsquire(page);
    await scriptTagger(page);
    const token = `journey-${width}-${crypto.randomUUID().slice(0, 8)}`;
    const title = `Export stalls (${token})`;
    const REASON = "The client files on Friday.";
    await scriptGrouper(page, {
      rules: [{ commentIncludes: [token], step: { group: title, reason: "Scripted: the same stall." } }],
    });
    const sent: string[] = [];
    for (const words of ["first", "second", "third"]) {
      const conversationId = crypto.randomUUID();
      const response = await page.request.post("/api/reports", {
        data: { submissionKey: crypto.randomUUID(), rating: "terrible", conversationId },
      });
      expect(response.status()).toBe(201);
      const { report } = (await response.json()) as { report: { reference: string } };
      const commented = await page.request.post("/api/reports/comment", {
        data: {
          reference: report.reference,
          conversationId,
          comment: `The export stalled a ${words} time. Marker ${token}`,
          basis: "own",
        },
      });
      expect(commented.status()).toBe(201);
      sent.push(report.reference);
    }
    const [urgent, excluded, plain] = sent as [string, string, string];

    await page.setViewportSize({ width, height: 844 });
    await actAs(page, "Triager");
    await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
    expect(
      (await page.request.post(`/api/inbox/reports/${urgent}/escalation`, { data: { reason: REASON } })).status(),
    ).toBeLessThan(300);

    // The real job proposes the group as the Inbox is used.
    await expect
      .poll(
        async () =>
          // Each look at the review is a use of the Inbox, which starts a job that is due.
          (await page.request.get("/api/inbox/groups")).ok() &&
          (
            await queryDatabase<{ open: number }>(
              `select count(*)::int as open from group_proposals p join feedback_groups g on g.id = p.group_id
                where g.title = $1 and p.status = 'proposed'`,
              [title],
            )
          )[0]?.open,
        { timeout: 60_000 },
      )
      .toBe(3);
    // The Inbox itself names the way in, counting every group that awaits review.
    const [waiting] = await queryDatabase<{ groups: number }>(
      "select count(*)::int as groups from feedback_groups where status = 'proposed'",
    );
    const groups = waiting?.groups ?? 0;
    expect(groups).toBeGreaterThanOrEqual(1);
    const counted = (count: number) =>
      count === 0 ? "Feedback groups →" : `Review ${count} suggested ${count === 1 ? "group" : "groups"} →`;
    await page.reload();
    const link = page.getByRole("link", { name: counted(groups), exact: true });
    await expect(link).toBeVisible();
    // It is reached without scrolling sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const box = await link.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
    await link.click();
    await expect(page).toHaveURL(/\/inbox\/groups$/);

    // One navigation, the Inbox list still beside or above the review.
    await expect(page.getByRole("navigation")).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Kanban", exact: true })).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "In Stride", exact: true })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Reports" })).toBeVisible();

    const proposed = group(page, title);
    await expect(proposed.getByTestId("group-row")).toHaveCount(3);
    await expect(proposed.getByTestId("group-approved")).toHaveCount(0);
    await expect(proposed.getByRole("heading").getByRole("link")).toHaveCount(0);
    // Each row is titled by the start of the report's own words, as in the Inbox.
    await expect(row(page, urgent)).toContainText("The export stalled a first time");
    await expect(row(page, urgent)).not.toContainText(token);
    await expect(
      page.getByTestId("inbox-report").filter({ hasText: urgent }).locator(".rtitle"),
    ).toHaveText("The export stalled a first time");
    // The urgent report is marked on its row, as in the Inbox list; the others are not.
    await expect(row(page, urgent).getByTestId("inbox-urgent")).toHaveText("Urgent review");
    await expect(row(page, excluded).getByTestId("inbox-urgent")).toHaveCount(0);
    await expect(row(page, plain).getByTestId("inbox-urgent")).toHaveCount(0);

    // Hold one report back, then open the urgent one: the whole working report.
    await proposed.getByRole("checkbox", { name: new RegExp(`Include report ${excluded} `) }).uncheck();
    const opener = row(page, urgent).getByTestId("group-row-link");
    await opener.click();
    const overlay = page.getByTestId("report-overlay");
    await expect(overlay.getByTestId("triage-card-reference")).toHaveText(urgent);
    await expect(overlay.getByTestId("triage-card-comment")).toContainText("stalled a first time");
    await expect(overlay.getByTestId("internal-escalation-reason")).toContainText(REASON);
    const edge = await overlay.boundingBox();
    expect(edge && edge.x >= 0 && edge.x + edge.width <= width).toBe(true);
    // It is worked on there: a tag and a private comment save from inside it.
    const tagging = overlay.getByTestId("tagging");
    await addTag(tagging, "Slow");
    await expect(tagging.getByRole("button", { name: "Remove tag Slow", exact: true })).toBeVisible();
    await overlay.getByLabel("Add an internal comment").fill("Checked from the group review.");
    await overlay.getByRole("button", { name: "Add private comment" }).click();
    await expect(overlay.getByTestId("internal-thread").getByRole("listitem")).toHaveCount(1);
    expect(
      await queryDatabase(
        `select t.label from report_tags rt join tags t on t.id = rt.tag_id join reports r on r.id = rt.report_id
          where r.reference = $1`,
        [urgent],
      ),
    ).toEqual([{ label: "Slow" }]);
    await page.screenshot({ path: `e2e/.results/group-screens/actual-journey-report-${width}.png` });

    // Closing returns to the row, with the exclusion as it was left.
    await overlay.getByRole("button", { name: "Close report" }).click();
    await expect(overlay).not.toBeVisible();
    await expect(page).toHaveURL(/\/inbox\/groups$/);
    await expect(opener).toBeFocused();
    await expect(
      proposed.getByRole("checkbox", { name: new RegExp(`Include report ${excluded} `) }),
    ).not.toBeChecked();

    await proposed.getByRole("button", { name: `Approve group: ${title}` }).click();
    await expect(proposed.getByTestId("group-approved")).toBeVisible();
    await expect(proposed.getByTestId("group-counts")).toHaveText("2 reports · 1 firm");
    await expect(row(page, urgent).getByTestId("inbox-urgent")).toHaveText("Urgent review");
    const [saved] = await queryDatabase<{ id: string }>("select id from feedback_groups where title = $1", [title]);
    await expect(proposed.getByRole("heading").getByRole("link", { name: title })).toHaveAttribute(
      "href",
      `/kanban?group=${saved?.id}`,
    );
    await page.screenshot({ path: `e2e/.results/group-screens/actual-journey-approved-${width}.png` });

    // Back in the Inbox the count is gone, the approved group is still a click away,
    // and a grouped report names its group.
    await page.getByRole("navigation", { name: "In Stride" }).getByRole("link", { name: "Inbox" }).click();
    await expect(page).toHaveURL(/\/inbox\/ESQ-[0-9A-Z]{8}$/);
    await expect(link).toHaveCount(0);
    const back = page.getByRole("link", { name: counted(groups - 1), exact: true });
    await expect(back).toBeVisible();
    await page.goto(`/inbox/${plain}`);
    await expect(page.getByTestId("report-grouping").getByRole("link", { name: title })).toHaveAttribute(
      "href",
      `/kanban?group=${saved?.id}`,
    );
    await back.click();
    await expect(group(page, title).getByTestId("group-approved")).toBeVisible();
    await expect(row(page, excluded)).toHaveAttribute("data-state", "held");
  });
}
