import { expect, test, type Page } from "@playwright/test";
import { enterEsquire, scriptGrouper } from "./support/app";

/** Real form submissions through the test server, with the scripted fake providers. */
async function report(page: Page, comment: string) {
  const conversationId = crypto.randomUUID();
  const saved = await page.request.post("/api/reports", {
    data: { submissionKey: crypto.randomUUID(), conversationId, rating: "not_good" },
  });
  expect(saved.ok()).toBeTruthy();
  const { report: { reference } } = await saved.json();
  const added = await page.request.post("/api/reports/comment", {
    data: { conversationId, reference, comment, basis: "own" },
  });
  expect(added.ok()).toBeTruthy();
  return reference as string;
}

async function inbox(page: Page, persona: "triager" | "product_owner") {
  const switched = await page.request.post("/api/persona", { form: { persona } });
  expect(switched.ok()).toBeTruthy();
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
}

test("review leaves evidence unread until approval, then a group and its omitted report stay independently accessible", async ({ page }) => {
  test.setTimeout(90_000);
  await enterEsquire(page);
  const name = "Lost numbering on Word export";
  const reason = "The exported list has no numbers.";
  await scriptGrouper(page, { rules: [{ commentIncludes: ["numbering example"], step: { group: name, reason } }] });
  try {
    const refs = [];
    for (let i = 1; i <= 3; i++) refs.push(await report(page, `Numbering example ${i} lost its list numbers`));

    expect((await page.request.post("/api/staff", {
      data: { type: "read", read: true, reference: refs[0] },
    })).status()).toBe(403);
    await inbox(page, "triager");
    await expect(page.getByTestId("triage-card")).toHaveCount(0);
    await page.getByLabel("Filter", { exact: true }).selectOption("Suggested group");
    await page.getByLabel("Search reports").fill("numbering example");
    await expect(page.getByTestId("inbox-report")).toHaveCount(3, { timeout: 45_000 });
    const tile = page.getByRole("button", { name: /May belong together/ });
    const dialog = page.getByRole("dialog", { name: "Review grouping" });
    async function review() {
      await tile.click();
      if (await dialog.getByLabel("Suggested group").count()) {
        await dialog.getByLabel("Suggested group").selectOption({ label: `${name} (3)` });
      }
      await expect(dialog.getByLabel("Group name")).toHaveValue(name);
    }
    await review();
    const first = dialog.locator(".proposal").filter({ hasText: "Numbering example 1" });
    await first.locator("button.expand").click();
    await expect(first.getByText(reason, { exact: false })).toBeVisible();
    await expect(first.getByRole("checkbox")).toBeChecked();
    await expect(first.getByText(new RegExp(refs[0]!))).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Filter", { exact: true })).toHaveValue("Suggested group");
    await expect(page.locator(".r.unread").filter({ hasText: "Numbering example" })).toHaveCount(3);

    await review();
    await dialog.getByRole("checkbox", { name: /Numbering example 3/ }).uncheck();
    await dialog.getByRole("button", { name: "Approve group (2)" }).click();
    await expect(dialog).toHaveCount(0);
    const group = page.getByTestId("inbox-group").filter({ hasText: name });
    await group.locator(".subject").click();
    await expect(page.getByText(/Acknowledged by Tomas Reyes/)).toHaveCount(2);
    await page.getByLabel("Private note").fill("Keep the original examples");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByText(/Keep the original examples/)).toBeVisible();
    await page.getByRole("button", { name: "Back to Inbox" }).click();
    await page.getByRole("button", { name: /Unread reports/ }).click();
    await page.getByLabel("Search reports").fill("numbering example");
    await expect(page.getByTestId("inbox-report")).toHaveCount(1);
    await expect(page.getByTestId("inbox-report")).toContainText(refs[2]!);

    await inbox(page, "product_owner");
    await page.getByRole("button", { name: /May match existing work/ }).click();
    const suggestion = dialog.locator(".proposal").filter({ hasText: "Numbering example 3" });
    await expect(suggestion).toContainText(name);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByLabel("Search reports").fill(refs[2]!);
    await page.getByLabel("Sort").selectOption("Most votes");
    await page.getByTestId("inbox-report").locator(".subject").click();
    await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Ingrid Solberg");
    await page.getByRole("link", { name: "Back to Inbox" }).click();
    await expect(page.getByLabel("Search reports")).toHaveValue(refs[2]!);
    await expect(page.getByLabel("Sort")).toHaveValue("Most votes");
    await expect(page.getByLabel("Filter", { exact: true })).toHaveValue("Existing work");
    await expect(page.getByTestId("inbox-report")).not.toHaveClass(/unread/);
  } finally {
    await scriptGrouper(page, { release: true });
  }
});

test("either staff role can manually group, split a pair, archive and restore", async ({ page }) => {
  await enterEsquire(page);
  await report(page, "Paragraph numbering case A");
  await report(page, "Paragraph numbering case B");
  await inbox(page, "product_owner");
  await page.getByLabel("Search reports").fill("paragraph numbering case");
  await page.getByLabel("Select all visible").check();
  await page.getByRole("button", { name: "Group reports" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Group name").fill("Paragraph list format");
  await dialog.getByRole("button", { name: "Approve group (2)" }).click();
  await page.getByTestId("inbox-group").filter({ hasText: "Paragraph list format" }).locator(".subject").click();
  await page.getByRole("button", { name: "Split out" }).first().click();
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  await page.getByLabel("Search reports").fill("paragraph numbering case");
  await expect(page.getByTestId("inbox-report")).toHaveCount(2);
  await page.getByLabel("Select all visible").check();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("No matching reports")).toBeVisible();
  await page.getByRole("link", { name: "Archived reports" }).click();
  await expect(page.getByRole("heading", { name: "Archived reports", exact: true })).toBeVisible();
  await page.getByLabel("Search reports").fill("paragraph numbering case");
  await expect(page.getByTestId("inbox-report")).toHaveCount(2);
  await page.getByLabel("Select all visible").check();
  await page.getByRole("button", { name: "Unarchive" }).click();
  await expect(page.getByText("Restored to Inbox and Kanban.")).toBeVisible();
  await expect(page.getByTestId("inbox-report")).toHaveCount(0);
  await inbox(page, "triager");
  await page.getByLabel("Search reports").fill("paragraph numbering case");
  await expect(page.getByTestId("inbox-report")).toHaveCount(2);
});
