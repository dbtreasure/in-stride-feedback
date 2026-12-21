import { expect, type Page } from "@playwright/test";
import { WORD_REPORTS } from "../lib/demo/word-reports.mjs";
import { actAs, addTag, enterEsquire, queryDatabase, scriptGrouper, scriptTagger } from "./support/app";
import { test } from "./support/raw-reports";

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

const group = (page: Page, title: string) =>
  page.getByTestId("inbox-group").filter({ hasText: title });

const row = (page: Page, reference: string) =>
  page.locator(`.proposal:has(#evidence-${reference})`);

async function openProposal(page: Page, title: string, size: number) {
  await page.getByRole("button", { name: /May belong together/ }).click();
  const dialog = page.getByRole("dialog", { name: "Review grouping" });
  await expect(dialog).toBeVisible();
  const picker = dialog.getByLabel("Suggested group");
  if (await picker.count()) await picker.selectOption({ label: `${title} (${size})` });
  await expect(dialog.getByLabel("Group name")).toHaveValue(title);
  await expect(dialog.getByRole("checkbox")).toHaveCount(size);
  return dialog;
}

async function unread(refs: string[]) {
  const rows = await queryDatabase<{ reference: string }>(
    "select reference from reports where reference = any($1) and acknowledged_by is null order by reference",
    [refs],
  );
  return rows.map((r) => r.reference);
}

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
    await page.emulateMedia({ colorScheme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const surface of [page.locator("main"), page.getByRole("dialog")]) {
        if (!(await surface.count())) continue;
        const box = await surface.boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
        expect(await surface.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
      await page.screenshot({
        path: `e2e/.results/group-screens/actual-${name}-${width}-${colorScheme}.png`,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.afterEach(async ({ page }) => {
  // Leave the fake proposing that every report stand alone, with no call held.
  await scriptGrouper(page, { release: true });
});

test("a group bookmark checks access and staff role before redirecting", async ({ page }) => {
  const bookmark = `/inbox/groups?report=${HELD}`;
  const locked = await page.request.get(bookmark, { maxRedirects: 0 });
  expect(locked.headers().location).toBe("/");
  await enterEsquire(page);
  await page.goto(bookmark);
  await expect(page.getByText("In Stride is for triage and product staff.")).toBeVisible();
  await expect(page).toHaveURL(bookmark);
});

test("a triager holds one report back, approves each group, and every original still opens", async ({
  page,
  seedRawWordReports,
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

  // A pending assessment leaves the original visible and ungrouped.
  await actAs(page, "Triager");
  await expect(page.getByTestId("inbox-report").filter({ hasText: missedFiles })).toHaveClass(/unread/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await capture(page, "pending");
  await scriptGrouper(page, { rules, release: true });
  await seedRawWordReports();
  await page.reload();
  await expect.poll(async () => {
    await page.request.get("/api/inbox/groups");
    return (await queryDatabase<{ open: number }>(
      `select count(*)::int as open from jobs j join reports r on r.id = j.report_id
        where r.reference like 'ESQ-W0RD%' and j.state <> 'done'`,
    ))[0]?.open;
  }, { timeout: 60_000 }).toBe(0);
  await page.reload();

  const lost = group(page, HEADINGS);
  const stuck = group(page, BLOCKED);
  const dialog = await openProposal(page, HEADINGS, 9);
  await expect(page.getByTestId("inbox-report").filter({ hasText: missedFiles })).toHaveCount(0);
  expect(await membership(HEADINGS)).toEqual([{ reports: 0, firms: 0 }]);
  expect(await membership(BLOCKED)).toEqual([{ reports: 0, firms: 0 }]);
  const review = await (await page.request.get("/api/inbox/groups")).json();
  const suggested = review.review.groups.find((g: { title: string }) => g.title === HEADINGS);
  expect(suggested.status).toBe("proposed");
  expect(review.review.standAlone).toContainEqual(expect.objectContaining({ reference: missedFiles }));

  // Inspecting evidence must never change inclusion, membership or team read state.
  await capture(page, "before-approval");
  await row(page, HELD).getByRole("checkbox").uncheck();
  for (const report of WORD_REPORTS.slice(0, 9)) {
    const candidate = row(page, report.reference);
    const toggle = candidate.locator(".expand");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(candidate.locator(".evidence")).toContainText(report.comment);
    await expect(candidate.locator(".evidence")).toContainText("Scripted: mentions lost headings.");
    if (report.reference === references[1]) {
      const evidence = candidate.locator(".evidence");
      await expect(evidence.getByText(`Likely duplicate of ${references[0]}`)).toBeVisible();
      await expect(evidence.getByText("Fake grouper: scripted likely duplicate.")).toBeVisible();
    }
    await expect(candidate.getByRole("checkbox")).toBeChecked({ checked: report.reference !== HELD });
  }
  await expect(row(page, HELD)).toContainText("Hale Law");
  await expect(row(page, HELD)).not.toContainText("Held for review");
  await expect(dialog.getByRole("button", { name: "Approve group (8)" })).toBeEnabled();
  await capture(page, "one-held-back");
  expect(await unread(references)).toEqual(references);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Filter", { exact: true })).toHaveValue("Suggested group");
  expect(await membership(HEADINGS)).toEqual([{ reports: 0, firms: 0 }]);

  // Cancel discards the unsaved exclusion. Only the eight approved reports are acknowledged.
  await openProposal(page, HEADINGS, 9);
  await expect(row(page, HELD).getByRole("checkbox")).toBeChecked();
  await row(page, HELD).getByRole("checkbox").uncheck();
  await dialog.getByRole("button", { name: "Approve group (8)" }).click();
  await expect(lost).toContainText("8 reports · 7 firms");
  await expect(stuck).toHaveCount(0);
  expect(await membership(HEADINGS)).toEqual([{ reports: 8, firms: 7 }]);
  expect(await membership(BLOCKED)).toEqual([{ reports: 0, firms: 0 }]);
  expect(await unread(references)).toEqual([HELD, ...references.slice(9)]);

  await openProposal(page, BLOCKED, 2);
  for (const report of WORD_REPORTS.slice(9)) {
    await row(page, report.reference).locator(".expand").click();
    await expect(row(page, report.reference).locator(".evidence")).toContainText(report.comment);
  }
  await dialog.getByRole("button", { name: "Approve group (2)" }).click();
  await expect(stuck).toContainText("2 reports · 2 firms");
  expect(await membership(BLOCKED)).toEqual([{ reports: 2, firms: 2 }]);
  expect(await unread(references)).toEqual([HELD]);
  await capture(page, "after-approval");
  await page.reload();
  await expect(lost).toContainText("8 reports · 7 firms");
  await expect(stuck).toContainText("2 reports · 2 firms");

  // Each original remains accessible with its source text and its own staff card.
  for (const [title, originals] of [
    [HEADINGS, WORD_REPORTS.slice(0, 9).filter((r) => r.reference !== HELD)],
    [BLOCKED, WORD_REPORTS.slice(9)],
  ] as const) {
    await group(page, title).locator(".subject").click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.locator(".chunk")).toHaveCount(originals.length);
    for (const original of originals) {
      await page.locator(".chunk").filter({ hasText: original.reference }).locator("button.plain").click();
      await expect(page.getByTestId("triage-card-reference")).toHaveText(original.reference);
      await expect(page.getByTestId("triage-card-comment")).toHaveText(original.comment);
      await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
      await page.getByRole("link", { name: "Back to group" }).click();
    }
    await page.getByRole("button", { name: "Back to Inbox" }).click();
  }

  // The omitted original is a proposed match now. Previewing that match changes nothing.
  await page.getByRole("button", { name: /May match existing work/ }).click();
  await expect(row(page, HELD)).toContainText(HEADINGS);
  await expect(row(page, HELD).getByRole("button", { name: /Held for review/ })).toBeVisible();
  await expect(row(page, HELD).getByRole("checkbox")).not.toBeChecked();
  await row(page, HELD).locator(".expand").click();
  await capture(page, "existing-work");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("inbox-report").filter({ hasText: HELD })).toHaveClass(/unread/);
  expect(await membership(HEADINGS)).toEqual([{ reports: 8, firms: 7 }]);
  for (const reference of references) {
    expect((await page.request.get(`/api/inbox/reports/${reference}`)).status()).toBe(200);
  }
  // The missed-files report was never grouped, so it already stands alone.
  await page.getByLabel("Filter", { exact: true }).selectOption("Standalone");
  await expect(page.getByTestId("inbox-report").filter({ hasText: missedFiles })).toHaveCount(1);
  await actAs(page, "Product owner");
  await page.goto(`/inbox/groups?report=${references[9]}`);
  await expect(page.getByTestId("triage-card-reference")).toHaveText(references[9]!);
  await page.getByRole("link", { name: "Back to Inbox" }).click();
  await expect(stuck).toContainText("2 reports · 2 firms");
  await expect(lost).toContainText("8 reports · 7 firms");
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
    await expect(page).toHaveURL(/\/inbox$/);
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
    await page.reload();
    const tile = page.getByRole("button", { name: /May belong together/ });
    const before = Number(await tile.locator("b").innerText());
    expect(before).toBeGreaterThanOrEqual(3);
    const box = await tile.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
    const dialog = await openProposal(page, title, 3);
    await expect(row(page, urgent).locator(".expand")).toContainText("The export stalled a first time");
    await expect(row(page, urgent).locator(".expand")).not.toContainText(token);
    await expect(page.getByTestId("inbox-report").filter({ hasText: urgent }).locator(".subject"))
      .toHaveText("The export stalled a first time");
    await row(page, excluded).getByRole("checkbox").uncheck();
    await row(page, urgent).locator(".expand").click();
    await expect(row(page, urgent).locator(".pill.confirmed")).toHaveText("Urgent");
    await expect(row(page, excluded).locator(".pill.confirmed")).toHaveCount(0);
    await expect(row(page, plain).locator(".pill.confirmed")).toHaveCount(0);
    await expect(row(page, urgent).locator(".evidence")).toContainText(token);
    await expect(row(page, urgent).locator(".evidence")).toContainText("Scripted: the same stall.");
    expect(await unread(sent)).toEqual([...sent].sort());
    await row(page, urgent).getByRole("button", { name: "Open report" }).click();
    await expect(dialog).toHaveCount(0);
    const card = page.getByTestId("triage-card");
    await expect(card.getByTestId("triage-card-reference")).toHaveText(urgent);
    await expect(card.getByTestId("triage-card-comment")).toContainText("stalled a first time");
    await expect(card.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
    await card.getByTestId("internal-escalation").locator("summary").click();
    await expect(card.getByTestId("internal-escalation-reason")).toContainText(REASON);
    const edge = await card.boundingBox();
    expect(edge && edge.x >= 0 && edge.x + edge.width <= width).toBe(true);
    await addTag(card.getByTestId("tagging"), "Slow");
    await expect(card.getByRole("button", { name: "Remove tag Slow", exact: true })).toBeVisible();
    await card.getByLabel("Private note").fill("Checked from the group review.");
    await card.getByRole("button", { name: "Add note" }).click();
    await expect(card.getByTestId("internal-thread").getByRole("listitem")).toHaveCount(1);
    expect(await queryDatabase(
      `select t.label from report_tags rt join tags t on t.id = rt.tag_id join reports r on r.id = rt.report_id
       where r.reference = $1`, [urgent],
    )).toEqual([{ label: "Slow" }]);
    await page.screenshot({ path: `e2e/.results/group-screens/actual-journey-report-${width}.png` });

    await card.getByRole("link", { name: "Back to Inbox" }).click();
    await expect(page.getByLabel("Filter", { exact: true })).toHaveValue("Suggested group");
    await expect(dialog).toHaveCount(0);
    await openProposal(page, title, 3);
    await expect(row(page, excluded).getByRole("checkbox")).toBeChecked();
    await row(page, excluded).getByRole("checkbox").uncheck();
    await dialog.getByRole("button", { name: "Approve group (2)" }).click();
    const approved = group(page, title);
    await expect(approved).toContainText("2 reports · 1 firm");
    await expect(approved.locator(".pill.confirmed")).toHaveText("Urgent");
    await expect(tile.locator("b")).toHaveText(String(before - 3));
    expect(await unread(sent)).toEqual([excluded]);
    await page.screenshot({ path: `e2e/.results/group-screens/actual-journey-approved-${width}.png` });
    await page.goto(`/inbox/${plain}`);
    await expect(page.getByTestId("report-grouping")).toHaveText(title);
    await page.getByTestId("report-grouping").click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.locator(".chunk").filter({ hasText: excluded })).toHaveCount(0);
    await expect(page.locator(".chunk").filter({ hasText: urgent })).toHaveCount(1);
  });
}
