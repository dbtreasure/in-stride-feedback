import { expect, test, type Page } from "@playwright/test";
import { actAs, addTag, currentConversationId, enterEsquire, queryDatabase, scriptTagger } from "./support/app";

// Tag proposals and the background job behind them, run against the actual
// app with the fake tagging model (lib/ai/fake-tagger.ts). Nothing here is
// evidence of how the real model tags a report.

/** The attorney rates through the feedback form; returns the report's reference. */
async function sendFormReport(page: Page, rating: "Not good" | "Fine"): Promise<string> {
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: rating }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  return page.getByTestId("report-reference").innerText();
}

async function openCardAsTriager(page: Page, reference: string) {
  await actAs(page, "Triager");
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await page.getByTestId("inbox-report").filter({ hasText: reference }).locator(".subject").click();
  await expect(page).toHaveURL((url) => url.pathname === `/inbox/${reference}`);
  await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
  return page.getByTestId("tagging");
}

test.afterEach(async ({ page }) => {
  // Leave the fake proposing nothing, with no call held, for the next check.
  await scriptTagger(page, { release: true });
});

test("a triager approves and corrects the tags AI proposed", async ({ page }) => {
  await enterEsquire(page);
  await scriptTagger(page, {
    steps: [
      {
        tags: [
          { tagId: "word_export", reason: "The attorney was exporting to Word." },
          { tagId: "slow", reason: "The export took a while." },
        ],
      },
    ],
  });
  const reference = await sendFormReport(page, "Not good");

  // The attorney can reach none of it.
  expect((await page.request.get(`/api/inbox/reports/${reference}/tagging`)).status()).toBe(403);
  expect(
    (
      await page.request.post(`/api/inbox/reports/${reference}/tags`, {
        data: { tagId: "praise" },
      })
    ).status(),
  ).toBe(403);

  const tagging = await openCardAsTriager(page, reference);

  // The job ran after the attorney's response; its proposals are not tags.
  // Its state reads as what it is about and sits in the tag panel, with no
  // footer elsewhere that could pass for "triage finished".
  await expect(tagging.getByTestId("tagging-job-state")).toHaveAttribute("data-state", "done");
  await expect(tagging.getByTestId("tagging-job-state")).toHaveText("Suggestions ready");
  await expect(page.getByTestId("tagging-job")).toHaveCount(1);
  await expect(tagging.getByTestId("tagging-job")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Background work" })).toHaveCount(0);
  await expect(page.getByText("AI tag suggestions")).toHaveCount(0);
  await expect(tagging.getByText("Done", { exact: true })).toHaveCount(0);
  // With suggestions waiting, the panel does not also say "No tags yet".
  await expect(tagging).not.toContainText("No tags yet");
  await expect(tagging.getByTestId("tagging-tags")).toHaveCount(0);
  await expect(tagging).not.toContainText("Not tags until you approve them");
  const proposals = tagging.getByTestId("tagging-proposals").getByRole("listitem");
  await expect(proposals).toHaveCount(2);
  await expect(proposals.nth(0)).toContainText("Word export");
  await expect(proposals.nth(0)).toContainText("The attorney was exporting to Word.");
  await expect(proposals.nth(1)).toContainText("Slow");
  // Each is a ticked chip; there is one action, not a pair of buttons per row.
  await expect(tagging.getByRole("checkbox", { name: "Word export" })).toBeChecked();
  await expect(tagging.getByRole("checkbox", { name: "Slow" })).toBeChecked();
  await expect(tagging.getByRole("button", { name: /^(Approve|Dismiss)/ })).toHaveCount(0);

  // Approve one and dismiss the other: untick it, then confirm once.
  await tagging.getByRole("checkbox", { name: "Slow" }).uncheck();
  await tagging.getByRole("button", { name: "Confirm tags" }).click();
  const tags = tagging.getByTestId("tagging-tags").getByRole("listitem");
  await expect(tagging.getByRole("heading", { name: "Tags", exact: true })).toBeVisible();
  await expect(tags).toHaveCount(1);
  await expect(tags.nth(0)).toContainText("Word export");
  await expect(tags.nth(0)).toContainText("Proposed by AI, approved by Tomas Reyes");
  await expect(tagging.getByTestId("tagging-proposals")).toHaveCount(0);
  expect(
    await queryDatabase(
      `select tag_id, status from tag_proposals
        where report_id = (select id from reports where reference = $1) order by tag_id`,
      [reference],
    ),
  ).toEqual([
    { tag_id: "slow", status: "dismissed" },
    { tag_id: "word_export", status: "approved" },
  ]);

  // Correct the other: add the right tag by hand, with nothing to open first.
  await expect(tagging.getByRole("button", { name: "Edit labels" })).toHaveCount(0);
  await addTag(tagging, "Lost formatting");
  await expect(tags).toHaveCount(2);
  await expect(tags.nth(1)).toContainText("Lost formatting");
  await expect(tags.nth(1)).toContainText("Added by Tomas Reyes");

  // A tag added by mistake comes off again.
  await addTag(tagging, "Praise");
  await expect(tags).toHaveCount(3);
  await tagging.getByRole("button", { name: "Remove tag Praise" }).click();
  await expect(tags).toHaveCount(2);

  // It is all saved: a reload and the product owner see the same tags.
  await page.reload();
  await expect(tags).toHaveCount(2);
  await expect(tagging.getByTestId("tagging-proposals")).toHaveCount(0);
  await actAs(page, "Product owner");
  await page.goto(`/inbox/${reference}`);
  await expect(tags).toHaveText([/Word export/, /Lost formatting/]);
  // The dismissed tag is not on the report, but can still be added by hand.
  await tagging.getByLabel("Add a tag").fill("slo");
  await expect(tagging.getByRole("option", { name: "Slow", exact: true })).toHaveCount(1);
  await tagging.getByLabel("Add a tag").fill("");
});

test("a report stays triageable while its job is held, retrying and failed, and a triager retries the failed job", async ({
  page,
}) => {
  await enterEsquire(page);
  // The first call is held until released and then fails; so does every later one.
  await scriptTagger(page, { steps: [{ hold: true, fail: true }], fallback: { fail: true } });
  const reference = await sendFormReport(page, "Fine");
  const tagging = await openCardAsTriager(page, reference);
  const card = page.getByTestId("triage-card");
  const state = tagging.getByTestId("tagging-job-state");
  const tags = tagging.getByTestId("tagging-tags").getByRole("listitem");

  // Pending: the card reads in full and takes a tag by hand.
  await expect(state).toHaveText("Suggesting…");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Fine");
  await expect(card.getByTestId("triage-card-customer")).toHaveText("Maya Chen");
  await addTag(tagging, "Incomplete work");
  await expect(tags).toHaveText([/Incomplete work/]);
  await expect(state).toHaveText("Suggesting…");

  // The provider answers with a failure: the job waits to retry.
  await scriptTagger(page, { release: true, fallback: { fail: true } });
  await expect(state).toHaveText("Retrying suggestions");
  await expect(tagging).toContainText("Attempt 1 of 5 did not succeed.");
  await expect(tagging.getByTestId("tagging-job-error")).toHaveText(
    "Last error: Fake tagger: scripted failure.",
  );
  await expect(tagging.getByRole("button", { name: "Retry" })).toHaveCount(0);

  // The waits (30 seconds, doubling) are skipped by making the job due, as if
  // the time had passed. Using the card is what starts each further attempt.
  for (const attempt of [2, 3, 4]) {
    const moved = await queryDatabase(
      `update jobs set run_at = now() - interval '1 second'
        where state = 'retrying'
          and report_id = (select id from reports where reference = $1)
        returning id`,
      [reference],
    );
    expect(moved).toHaveLength(1);
    await expect(tagging).toContainText(`Attempt ${attempt} of 5 did not succeed.`, {
      timeout: 15_000,
    });
  }
  await queryDatabase(
    `update jobs set run_at = now() - interval '1 second'
      where state = 'retrying' and report_id = (select id from reports where reference = $1)`,
    [reference],
  );

  // Failed after the fifth attempt: still readable, still taggable by hand.
  await expect(state).toHaveText("Suggestions failed", { timeout: 15_000 });
  await expect(tagging).toContainText("All 5 attempts failed. Retry it, or tag the report by hand.");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("Fine");
  await addTag(tagging, "Slow");
  await expect(tags).toHaveText([/Incomplete work/, /Slow/]);
  await page.reload();
  await expect(state).toHaveText("Suggestions failed");
  await expect(tags).toHaveCount(2);

  // The provider is back. The triager retries the job, and it succeeds.
  await scriptTagger(page, {
    fallback: { tags: [{ tagId: "praise", reason: "The attorney was pleased." }] },
  });
  await tagging.getByRole("button", { name: "Retry" }).click();
  await expect(state).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  await expect(state).toHaveText("Suggestions ready");
  await expect(tagging.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(tagging.getByTestId("tagging-job-error")).toHaveCount(0);
  const proposals = tagging.getByTestId("tagging-proposals").getByRole("listitem");
  await expect(proposals).toHaveText([/Praise.*The attorney was pleased\./]);

  // Her hand-added tags stood throughout, and the proposal is hers to approve.
  await expect(tags).toHaveText([/Incomplete work/, /Slow/]);
  await expect(tagging.getByRole("checkbox", { name: "Praise" })).toBeChecked();
  await tagging.getByRole("button", { name: "Confirm tags" }).click();
  await expect(tags).toHaveText([/Incomplete work/, /Slow/, /Praise.*Proposed by AI, approved by Tomas Reyes/]);
});

test("staff retry grouping and a safe receipt from the report, with no retry for an expired send", async ({ page }) => {
  await enterEsquire(page);
  const providers = async (fail: boolean) => {
    const response = await page.request.post("/api/test/providers", {
      data: { grouper: [], grouperFallback: { fail }, email: [], emailFallback: { fail } },
    });
    expect(response.ok()).toBe(true);
  };
  const conversationId = await currentConversationId(page);
  try {
    await providers(true);
    const reference = await sendFormReport(page, "Fine");
    await openCardAsTriager(page, reference);
    await expect(page.getByTestId("receipt-detail")).toContainText("Attempt 1");
    const groupJobState = async () => {
      const response = await page.request.get(`/api/inbox/reports/${reference}/grouping`);
      return (await response.json()).grouping.job.state;
    };
    await expect.poll(groupJobState).toBe("retrying");
    const grouping = page.getByRole("button", { name: "Retry group suggestion" });
    const receipt = page.getByRole("button", { name: "Retry receipt" });
    await expect(grouping).toHaveCount(0);
    await expect(receipt).toHaveCount(0);

    // Skip the remaining backoff waits and simulate an ambiguous send from yesterday.
    await queryDatabase(
      `update jobs set state = 'failed', attempts = 5, updated_at = now(),
        payload = case when kind = 'send_receipt' then jsonb_build_object('firstSendAt', now() - interval '25 hours') else payload end
       where kind in ('propose_group', 'send_receipt') and state = 'retrying'
         and report_id = (select id from reports where reference = $1)`, [reference],
    );
    await page.reload();
    await expect(grouping).toBeVisible();
    await expect(page.getByTestId("receipt-state")).toHaveText("Failed");
    await expect(receipt).toHaveCount(0);
    await providers(false);
    await grouping.click();
    await expect.poll(groupJobState).toBe("done");
    await expect(grouping).toHaveCount(0);

    // Within the provider window, the same job can safely be retried.
    await queryDatabase(
      `update jobs set payload = jsonb_build_object('firstSendAt', now()), updated_at = now()
       where kind = 'send_receipt' and report_id = (select id from reports where reference = $1)`, [reference],
    );
    await page.reload();
    await receipt.click();
    await expect(receipt).toHaveCount(0);
    await expect(page.getByTestId("receipt-state")).toHaveText("Accepted by provider", { timeout: 15_000 });
  } finally {
    await Promise.all([
      providers(false),
      queryDatabase("delete from reports where conversation_id = $1", [conversationId]),
    ]);
  }
});
