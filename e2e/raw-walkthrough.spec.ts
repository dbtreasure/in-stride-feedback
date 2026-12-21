import { expect, type Page } from "@playwright/test";
import { WORD_REPORTS } from "../lib/demo/word-reports.mjs";
import { actAs, currentConversationId, enterEsquire, queryDatabase } from "./support/app";
import { test } from "./support/raw-reports";

test("staff group an Esquire submission with raw Word reports, archive and restore the work, then review its Linear draft", async ({
  page,
  archiveReports,
  seedRawWordReports,
}) => {
  await archiveReports();
  await seedRawWordReports();
  await enterEsquire(page);
  const conversation = await currentConversationId(page);
  try {
    await walkthrough(page);
  } finally {
    await queryDatabase("delete from reports where conversation_id = $1", [conversation]);
  }
});

async function walkthrough(page: Page) {
  const title = "Word downloads stall after Export";
  const comment = "Word export spins for minutes without downloading my brief.";
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: "Not good" }).click();
  const reference = await page.getByTestId("report-reference").innerText();
  await page.getByLabel("What didn't work for you?").fill(comment);
  await page.getByRole("button", { name: "Send comment" }).click();
  await expect(page.getByText("Thanks, we added your comment.")).toBeVisible();

  await actAs(page, "Triager");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  const reports = page.getByTestId("inbox-report");
  await expect(reports).toHaveCount(12);
  await expect(page.getByTestId("inbox-group")).toHaveCount(0);
  await reports.filter({ hasText: reference }).getByRole("button", { name: /^Word export spins/ }).click();
  await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
  await expect(page.getByTestId("triage-card-comment")).toHaveText(comment);
  await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
  await page.getByRole("link", { name: "Back to Inbox" }).click();

  // Staff select the two seeded download failures alongside the new submission.
  const members = [{ reference, comment }, ...WORD_REPORTS.slice(9)];
  for (const member of members) {
    await reports.filter({ hasText: member.reference }).getByRole("checkbox").check();
  }
  await page.getByRole("button", { name: "Group reports" }).click();
  const review = page.getByRole("dialog", { name: "Review grouping" });
  await review.getByLabel("Group name").fill(title);
  await review.getByRole("button", { name: /I clicked Export twice/ }).click();
  await expect(review.getByText(/The download never starts/)).toBeVisible();
  await review.getByRole("button", { name: "Approve group (3)" }).click();
  const group = page.getByTestId("inbox-group").filter({ hasText: title });
  const heading = page.getByRole("heading", { name: title, exact: true });
  await expect(group).toContainText("3 reports · 3 firms");
  await group.getByRole("button", { name: title, exact: true }).click();
  await expect(heading).toBeVisible();
  for (const member of members) await expect(page.getByText(member.reference, { exact: false })).toBeVisible();

  const board = page.getByTestId("board-summary");
  const card = page.getByTestId("work-item").filter({ hasText: title });
  const inbox = page.getByRole("link", { name: /^Inbox/ });
  const kanban = page.getByRole("link", { name: "Kanban" });
  await kanban.click();
  await expect(board).toHaveText("10 items · 12 reports");
  await expect(card.getByTestId("work-item-demand")).toContainText("3 reports · 3 firms");
  await card.getByTestId("work-item-title").click();
  await expect(heading).toBeVisible();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(board).toHaveText("9 items · 9 reports");
  await expect(card).toHaveCount(0);
  await inbox.click();
  await expect(reports).toHaveCount(9);
  await expect(group).toHaveCount(0);

  await page.getByRole("link", { name: "Archived reports" }).click();
  await expect(page.getByRole("heading", { name: "Archived reports" })).toBeVisible();
  await group.getByRole("button", { name: title, exact: true }).click();
  await expect(heading).toBeVisible();
  await page.getByRole("button", { name: "Unarchive" }).click();
  await expect(page.getByRole("heading", { name: "Archived reports" })).toBeVisible();
  await expect(group).toHaveCount(0);
  await inbox.click();
  await expect(group).toContainText("3 reports · 3 firms");

  await actAs(page, "Product owner");
  await kanban.click();
  await expect(board).toHaveText("10 items · 12 reports");
  await expect(card.getByTestId("work-item-demand")).toContainText("3 reports · 3 firms");
  await card.dragTo(page.getByRole("region", { name: "To do", exact: true }));
  await card.getByTestId("create-issue").click();
  await page.getByRole("button", { name: "Review 1 draft →" }).click();
  const draft = page.getByTestId("handoff-drafts");
  await expect(draft.getByLabel("Issue title")).toHaveValue(title);
  const evidence = await draft.getByLabel("Description and acceptance check (optional)").inputValue();
  for (const member of members) expect(evidence).toContain(`${member.reference}: “${member.comment}”`);
  await expect(draft.getByRole("button", { name: "Confirm & create 1 Linear issue" })).toBeVisible();
}
