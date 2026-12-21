import { expect, test } from "@playwright/test";
import {
  actAs,
  addTag,
  currentConversationId,
  enterEsquire,
  queryDatabase,
  scriptClassifier,
  scriptTagger,
  untilClassified,
} from "./support/app";

// A comment that arrives after AI already assessed the rating alone, run
// against the actual app with the fake classifier and the fake tagging model.
// Nothing here is evidence of how the real model tags a report.

const COMMENT = "Two of the five files were skipped.";

test.afterEach(async ({ page }) => {
  await scriptTagger(page, { release: true });
});

test("a late comment is reassessed on the same report and the approved tag stays approved", async ({
  page,
  browser,
}) => {
  // The attorney is prompted and rates; she has not commented yet.
  await enterEsquire(page);
  await scriptClassifier(page, [{ outcome: "complete_work", title: "Evidence matrix" }]);
  await scriptTagger(page, {
    steps: [
      {
        tags: [
          { tagId: "slow", reason: "From the rating alone." },
          { tagId: "praise", reason: "From the rating alone." },
        ],
      },
      {
        // The reassessment repeats the approved tag and reads the comment.
        tags: [
          { tagId: "slow", reason: "Again." },
          { tagId: "incomplete_work", reason: "The comment says files were skipped." },
        ],
      },
    ],
  });
  const conversationId = await currentConversationId(page);
  await untilClassified(page, () =>
    page.getByRole("button", { name: "Scenario: complete five-file review" }).click(),
  );
  const prompt = page.getByTestId("feedback-prompt");
  await prompt.getByRole("button", { name: "Not good" }).click();
  await expect(prompt.getByText("Thanks, your rating is saved.")).toBeVisible();
  const reference = await prompt.getByTestId("report-reference").innerText();

  // Meanwhile a triager, in her own browser, opens the rating-only report.
  const staffContext = await browser.newContext();
  const staff = await staffContext.newPage();
  await enterEsquire(staff);
  await actAs(staff, "Triager");
  await expect(staff).toHaveURL(/\/inbox$/);
  await staff.getByTestId("inbox-report").filter({ hasText: reference }).getByRole("link").click();
  // The Inbox already shows the newest report beside the list. Following its
  // link opens the same report at its own address, in a pane of its own, so
  // wait for that before typing: text typed into the first pane would go with it.
  await expect(staff).toHaveURL(new RegExp(`/inbox/${reference}$`));
  const card = staff.getByTestId("triage-card");
  const tagging = staff.getByTestId("tagging");
  const tags = tagging.getByTestId("tagging-tags").getByRole("listitem");
  const proposals = tagging.getByTestId("tagging-proposals").getByRole("listitem");

  // AI has finished assessing the rating alone. She approves one proposal.
  await expect(tagging.getByTestId("tagging-job-state")).toHaveAttribute("data-state", "done");
  await expect(card.getByTestId("triage-card-comment")).not.toContainText(COMMENT);
  await expect(proposals).toHaveText([/Slow.*From the rating alone\./, /Praise.*From the rating alone\./]);
  // Typing a suggested label in the picker approves that suggestion alone.
  await addTag(tagging, "Slow");
  await expect(tags).toHaveText([/Slow.*Proposed by AI, approved by Tomas Reyes/]);

  // Only now does the attorney add her comment, in her own words.
  const posted = page.waitForResponse((response) => response.url().endsWith("/api/reports/comment"));
  await prompt.getByLabel("What didn't work for you?").fill(COMMENT);
  await prompt.getByRole("button", { name: "Send comment" }).click();
  expect((await posted).status()).toBe(201);
  await expect(prompt.getByText("Thanks, we added your comment.")).toBeVisible();

  // The Inbox still lists one report for it.
  await staff.goto("/inbox");
  const row = staff.getByTestId("inbox-report").filter({ hasText: reference });
  await expect(row).toHaveCount(1);

  // Its card shows the comment and who wrote it, and the reassessed proposals.
  await row.getByRole("link").click();
  await expect(staff).toHaveURL(new RegExp(`/inbox/${reference}$`));
  await expect(card.getByTestId("triage-card-comment")).toHaveText(COMMENT);
  await expect(card.getByTestId("triage-card-authorship")).toBeVisible();
  await expect(tagging.getByTestId("tagging-job-state")).toHaveAttribute("data-state", "done");
  // The undecided proposal from the rating alone is replaced; the approved
  // tag is not proposed again and is still approved, by the same person.
  await expect(proposals).toHaveText([/Incomplete work.*The comment says files were skipped\./]);
  await expect(tags).toHaveText([/Slow.*Proposed by AI, approved by Tomas Reyes/]);

  // One report, and only assessment work: each job recorded the version it read.
  expect(
    await queryDatabase("select reference, comment, evidence_version from reports where conversation_id = $1", [
      conversationId,
    ]),
  ).toEqual([{ reference, comment: COMMENT, evidence_version: 2 }]);
  expect(
    await queryDatabase(
      `select kind, state, payload from jobs
        where report_id = (select id from reports where reference = $1)
          and kind = 'propose_tags'
        order by created_at`,
      [reference],
    ),
  ).toEqual([
    { kind: "propose_tags", state: "done", payload: { evidenceVersion: 1, discarded: false } },
    { kind: "propose_tags", state: "done", payload: { evidenceVersion: 2, discarded: false } },
  ]);
  // The only other work is the group proposal, assessed again like the tags,
  // and the report's one receipt, queued when it was created.
  expect(
    await queryDatabase(
      `select j.kind, count(distinct j.id)::int as jobs, count(distinct r.id)::int as receipts
         from jobs j join receipts r on r.report_id = j.report_id
        where j.report_id = (select id from reports where reference = $1)
          and j.kind <> 'propose_tags'
        group by j.kind
        order by j.kind`,
      [reference],
    ),
  ).toEqual([
    { kind: "propose_group", jobs: 2, receipts: 1 },
    { kind: "send_receipt", jobs: 1, receipts: 1 },
  ]);

  await staffContext.close();
});
