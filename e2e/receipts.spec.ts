import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { signedWebhookHeaders } from "../lib/email/sign-for-test";
import { actAs, currentConversationId, enterEsquire, queryDatabase } from "./support/app";
import { E2E_INBOUND_ADDRESS, E2E_TEST_INBOX, E2E_WEBHOOK_SECRET } from "./support/env.mjs";

// Receipts, run against the actual app with the fake email provider
// (lib/email/fake-sender.ts). No email is sent, and nothing here is evidence
// of how the real provider behaves. The webhook requests are signed here with
// the test server's fixed, non-secret signing value.

const WEBHOOK = "/api/webhooks/email";

interface SentEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  providerEmailId: string;
}

/** The emails the fake provider accepted for one report. */
async function sentFor(page: Page, reference: string): Promise<SentEmail[]> {
  const response = await page.request.post("/api/test/providers", { data: { sentEmails: true } });
  expect(response.status()).toBe(200);
  const { sentEmails } = (await response.json()) as { sentEmails: SentEmail[] };
  return sentEmails.filter((email) => email.subject.includes(reference));
}

async function scriptEmail(page: Page, fallback: { fail?: boolean }): Promise<void> {
  const response = await page.request.post("/api/test/providers", {
    data: { email: [], emailFallback: fallback },
  });
  expect(response.status()).toBe(200);
}

async function sendFormReport(page: Page, rating: "Not good" | "Fine"): Promise<string> {
  await page.getByRole("button", { name: "Feedback", exact: true }).click();
  await page.getByRole("button", { name: rating }).click();
  await expect(page.getByText("Thanks, your rating is saved.")).toBeVisible();
  return page.getByTestId("report-reference").innerText();
}

async function openReport(page: Page, reference: string) {
  await actAs(page, "Triager");
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
  await page.getByTestId("inbox-report").filter({ hasText: reference }).locator(".subject").click();
  await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
  await expect(page.getByTestId("triage-card-status")).toHaveText("Acknowledged by Tomas Reyes");
}

/** Reloads the card until the receipt shows the state; a job may still be running. */
async function expectReceiptState(page: Page, state: string): Promise<void> {
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("receipt-state")).toHaveText(state, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

/** Posts a provider event from outside the app: no access cookie, no persona. */
function postEvent(
  outside: APIRequestContext,
  event: unknown,
  options: { secret?: string } = {},
) {
  const body = JSON.stringify(event);
  return outside.post(WEBHOOK, {
    headers: signedWebhookHeaders({ secret: options.secret ?? E2E_WEBHOOK_SECRET, body }),
    data: body,
  });
}

test.afterEach(async ({ page }) => {
  await scriptEmail(page, {});
});

test("a report's one receipt is accepted, then delivered only by the provider's signed webhook", async ({
  page,
  request: outside,
}) => {
  await enterEsquire(page);
  const reference = await sendFormReport(page, "Not good");

  // The attorney adds a comment: still one report, and no second receipt.
  const commented = await page.request.post("/api/reports/comment", {
    data: {
      reference,
      conversationId: await currentConversationId(page),
      comment: "Marmot-comment: the export lost its headings.",
      basis: "own",
    },
  });
  expect(commented.status()).toBe(201);

  await openReport(page, reference);
  await expectReceiptState(page, "Accepted by provider");
  const receipt = page.getByTestId("receipt");
  await expect(receipt).toContainText("It has not confirmed delivery");

  // One email, to the test address only, with the reference and the follow-up
  // link and none of the attorney's feedback.
  const sent = await sentFor(page, reference);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.to).toBe(E2E_TEST_INBOX);
  expect(sent[0]?.text).toContain(
    `mailto:${E2E_INBOUND_ADDRESS}?subject=Follow-up%20on%20${reference}`,
  );
  const rendered = `${sent[0]?.subject}\n${sent[0]?.text}\n${sent[0]?.html}`.toLowerCase();
  for (const word of ["marmot", "headings", "not good", "not_good", "rating", "maya"]) {
    expect(rendered).not.toContain(word);
  }
  const event = {
    type: "email.delivered",
    created_at: new Date().toISOString(),
    data: { email_id: sent[0]?.providerEmailId, to: [E2E_TEST_INBOX] },
  };

  // The webhook caller is outside the access gate: every other route refuses it.
  expect((await outside.get("/api/inbox/reports")).status()).toBe(401);

  // A wrong signature, or none, is refused with nothing in the answer and no change.
  const wrong = await postEvent(outside, event, {
    secret: `whsec_${Buffer.from("not the signing value").toString("base64")}`,
  });
  expect(wrong.status()).toBe(401);
  expect(await wrong.text()).toBe("");
  const unsigned = await outside.post(WEBHOOK, { data: event });
  expect(unsigned.status()).toBe(401);
  expect(await unsigned.text()).toBe("");
  await page.reload();
  await expect(page.getByTestId("receipt-state")).toHaveText("Accepted by provider");

  // The signed event is accepted, and its answer carries nothing either.
  const signed = await postEvent(outside, event);
  expect(signed.status()).toBe(204);
  expect(await signed.text()).toBe("");
  await expectReceiptState(page, "Delivered to mail server");
  await expect(receipt).toContainText("whether anyone has seen it is not known");
  await expect(receipt).not.toContainText(/inbox|received|opened/i);

  // The product owner sees the same state; the attorney sees no card at all.
  await actAs(page, "Product owner");
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByTestId("receipt-state")).toHaveText("Delivered to mail server");
  await actAs(page, "Attorney");
  await page.goto(`/inbox/${reference}`);
  await expect(page.getByTestId("receipt")).toHaveCount(0);

  // Still exactly one receipt and one email for the report.
  expect(await sentFor(page, reference)).toHaveLength(1);
  const rows = await queryDatabase(
    `select r.state from receipts r join reports p on p.id = r.report_id where p.reference = $1`,
    [reference],
  );
  expect(rows).toEqual([{ state: "delivered" }]);
});

test("a receipt the provider will not take stays queued, and a bounce is shown as a bounce", async ({
  page,
  request: outside,
}) => {
  await enterEsquire(page);
  await scriptEmail(page, { fail: true });
  const reference = await sendFormReport(page, "Fine");

  await openReport(page, reference);
  const receipt = page.getByTestId("receipt");
  await expect(async () => {
    await page.reload();
    await expect(receipt).toContainText("Attempt 1 of 5", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId("receipt-state")).toHaveText("Queued");
  await expect(page.getByTestId("receipt-error")).toHaveText(
    "Last error: Fake email provider: scripted failure.",
  );
  expect(await sentFor(page, reference)).toHaveLength(0);
  // The report is as triageable as ever meanwhile.
  await expect(page.getByTestId("triage-card-rating")).toHaveText("Fine");

  // The provider is back. The wait is skipped by making the job due; using
  // the Inbox starts due jobs, including the next attempt.
  await scriptEmail(page, {});
  const moved = await queryDatabase(
    `update jobs set run_at = now() - interval '1 second'
      where kind = 'send_receipt' and state = 'retrying'
        and report_id = (select id from reports where reference = $1)
      returning id`,
    [reference],
  );
  expect(moved).toHaveLength(1);
  await page.getByRole("link", { name: "Back to Inbox" }).click();
  await page.getByTestId("inbox-report").filter({ hasText: reference }).locator(".subject").click();
  await expect(page.getByTestId("triage-card-reference")).toHaveText(reference);
  await expectReceiptState(page, "Accepted by provider");
  await expect(page.getByTestId("receipt-error")).toHaveCount(0);

  const sent = await sentFor(page, reference);
  expect(sent).toHaveLength(1);
  const bounced = await postEvent(outside, {
    type: "email.bounced",
    created_at: new Date().toISOString(),
    data: { email_id: sent[0]?.providerEmailId, to: [E2E_TEST_INBOX] },
  });
  expect(bounced.status()).toBe(204);
  await expectReceiptState(page, "Bounced");
  await expect(receipt).toContainText("It was not delivered.");
});

test("the receipt section reads quietly in each state at desktop and narrow widths", async ({
  page,
}) => {
  await enterEsquire(page);
  const reference = await sendFormReport(page, "Fine");
  await openReport(page, reference);
  await expectReceiptState(page, "Accepted by provider");
  const receipt = page.getByTestId("receipt");
  const state = page.getByTestId("receipt-state");
  const detail = page.getByTestId("receipt-detail");

  /** Screenshots of the section alone, kept with the run's results for visual review. */
  const capture = async (name: string) => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await receipt.scrollIntoViewIfNeeded();
      // Nothing in the section is clipped or runs off the screen.
      const box = await receipt.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
      await receipt.screenshot({ path: `e2e/.results/receipt-screens/${name}-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  /** Puts the stored receipt and its job in a state the fake provider cannot reach quickly. */
  const store = async (receiptSql: string, jobSql: string) => {
    await queryDatabase(
      `update receipts set ${receiptSql} where report_id = (select id from reports where reference = $1)`,
      [reference],
    );
    await queryDatabase(
      `update jobs set ${jobSql} where kind = 'send_receipt'
        and report_id = (select id from reports where reference = $1)`,
      [reference],
    );
    await page.reload();
  };

  await expect(detail).toHaveText(
    "The email provider accepted the receipt for sending. It has not confirmed delivery to the recipient's mail server.",
  );
  await capture("accepted");

  // Waiting for its first attempt, far in the future so nothing starts it.
  await store(
    "state = 'queued', provider_email_id = null",
    "state = 'pending', attempts = 0, last_error = null, run_at = now() + interval '1 day'",
  );
  await expect(state).toHaveText("Queued");
  await expect(detail).toHaveText("The receipt is waiting to be handed to the email provider.");
  await capture("queued");

  // Every attempt used up.
  await store(
    "state = 'queued'",
    "state = 'failed', attempts = 5, last_error = 'Fake email provider: scripted failure.'",
  );
  await expect(state).toHaveText("Failed");
  await expect(detail).toHaveText(
    "The receipt could not be handed to the email provider in 5 attempts. Nothing was sent.",
  );
  await expect(page.getByTestId("receipt-error")).toHaveText(
    "Last error: Fake email provider: scripted failure.",
  );
  await capture("failed");

  // What a server with no test inbox configured records (see the database tests).
  await store(
    "state = 'not_sent', not_sent_reason = 'no_test_inbox'",
    "state = 'done', attempts = 1, last_error = null",
  );
  await expect(state).toHaveText("Not sent");
  await expect(detail).toHaveText("No test inbox is configured, so no receipt was sent.");
  await capture("no-test-inbox");

  // Quiet: secondary-text size, and no control of any kind in the section.
  expect(await detail.evaluate((node) => getComputedStyle(node).fontSize)).toBe("12px");
  await expect(receipt.getByRole("button")).toHaveCount(0);
  await expect(receipt.getByRole("link")).toHaveCount(0);

  // The attorney's own confirmation claims nothing about email.
  await actAs(page, "Attorney");
  await page.goto("/");
  await expect(page.getByText(/inbox|delivered|receipt preview/i)).toHaveCount(0);
});
