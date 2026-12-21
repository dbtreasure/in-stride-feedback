import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { signedWebhookHeaders } from "../lib/email/sign-for-test";
import { actAs, enterEsquire, queryDatabase } from "./support/app";
import { E2E_INBOUND_ADDRESS, E2E_WEBHOOK_SECRET } from "./support/env.mjs";

// Inbound email, run against the actual app with the fake email provider
// (lib/email/fake-reader.ts). No email is received or sent, and nothing here
// is evidence of how the real provider behaves: the event body follows the
// provider's documentation and was not captured. The webhook requests are
// signed here with the test server's fixed, non-secret signing value.

const WEBHOOK = "/api/webhooks/email";
// A seeded attorney at Bell & Reed (lib/demo/data.mjs), on a reserved domain.
const KNOWN_SENDER = "Owen Bell <owen.bell@bell-reed.example>";
const STRANGER = "stranger@unknown-firm.example";

/** Places an email in the fake provider, then delivers the signed event that names it. */
async function emailArrives(
  page: Page,
  outside: APIRequestContext,
  email: { from: string; subject: string; text: string },
  options: { secret?: string } = {},
): Promise<{ emailId: string; status: number; body: string }> {
  const emailId = randomUUID();
  const placed = await page.request.post("/api/test/providers", {
    data: { receivedEmail: { emailId, to: [E2E_INBOUND_ADDRESS], ...email } },
  });
  expect(placed.status()).toBe(200);
  const body = JSON.stringify({
    type: "email.received",
    created_at: new Date().toISOString(),
    data: { email_id: emailId, from: email.from, to: [E2E_INBOUND_ADDRESS], subject: email.subject },
  });
  // From outside the app: no access cookie, no persona.
  const response = await outside.post(WEBHOOK, {
    headers: signedWebhookHeaders({ secret: options.secret ?? E2E_WEBHOOK_SECRET, body }),
    data: body,
  });
  return { emailId, status: response.status(), body: await response.text() };
}

async function referenceOf(emailId: string): Promise<string> {
  const rows = await queryDatabase<{ reference: string }>(
    "select reference from reports where inbound_email_id = $1",
    [emailId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]?.reference as string;
}

/**
 * Screenshots of the open report at the two widths, light and with the OS set
 * to dark, kept with the run's results for comparison with the approved
 * design. The window is tall enough to show the whole report, and nothing
 * runs off its side.
 */
async function capture(page: Page, name: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 1700 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `e2e/.results/inbox-screens/actual-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** Match the reference column, even when another report cites it in its title. */
const row = (page: Page, reference: string) =>
  page.getByTestId("inbox-report").filter({
    has: page.getByTestId("inbox-report-reference").filter({ hasText: reference }),
  });

test("an emailed report and an unknown sender's report appear in the Inbox as what they are", async ({
  page,
  request: outside,
}) => {
  await enterEsquire(page);
  const marker = `Okapi-${randomUUID().slice(0, 8)}`;

  // A wrong signature is refused with an empty answer and creates nothing.
  const refused = await emailArrives(
    page,
    outside,
    { from: KNOWN_SENDER, subject: "Refused", text: `${marker} refused` },
    { secret: `whsec_${Buffer.from("not the signing value").toString("base64")}` },
  );
  expect(refused.status).toBe(401);
  expect(refused.body).toBe("");
  expect(
    await queryDatabase("select 1 from reports where inbound_email_id = $1", [refused.emailId]),
  ).toEqual([]);

  // A known attorney writes in. The answer to the provider carries nothing.
  const known = await emailArrives(page, outside, {
    from: KNOWN_SENDER,
    subject: "The export lost my headings",
    text: `${marker} every heading in my Word export came out as <b>plain</b> text.`,
  });
  expect(known.status).toBe(204);
  expect(known.body).toBe("");
  const knownReference = await referenceOf(known.emailId);

  // Someone the app does not know writes in.
  const unknown = await emailArrives(page, outside, {
    from: STRANGER,
    subject: "Same problem here",
    text: `${marker} our downloads are blocked.`,
  });
  expect(unknown.status).toBe(204);
  const unknownReference = await referenceOf(unknown.emailId);

  // The known attorney follows up, citing the first reference.
  const followUp = await emailArrives(page, outside, {
    from: KNOWN_SENDER,
    subject: `Re: Follow-up on ${knownReference}`,
    text: `${marker} it happened again today.`,
  });
  expect(followUp.status).toBe(204);
  const followUpReference = await referenceOf(followUp.emailId);

  // The same Inbox as every other report.
  await actAs(page, "Triager");
  await page.goto("/inbox");

  const knownRow = row(page, knownReference);
  await expect(knownRow).toContainText("Bell & Reed");
  const unknownRow = row(page, unknownReference);
  await expect(unknownRow).toContainText("No firm");
  // Each is titled by the start of its own message.
  await expect(knownRow.locator(".subject")).toHaveText(
    `${marker} every heading in my Word export came out as…`,
  );
  await expect(unknownRow.locator(".subject")).toHaveText(`${marker} our downloads are blocked`);
  // Nothing in the row credits an attorney with the unknown sender's words.
  await expect(unknownRow).not.toContainText(/attorney/i);

  const followUpRow = row(page, followUpReference);
  await expect(followUpRow.locator(".subject")).toContainText("it happened again today");

  const card = page.getByTestId("triage-card");
  // The unknown sender's card: the warning, the address, no rating, no excerpt, no receipt.
  await unknownRow.locator(".subject").click();
  await expect(page.getByTestId("triage-card-reference")).toHaveText(unknownReference);
  await expect(card.getByTestId("report-source")).toHaveText("Email");
  await card.getByRole("button", { name: "PostHog Replay session" }).click();
  await expect(card.getByTestId("triage-demo-preview")).toContainText("no browser session to replay");
  await card.getByRole("button", { name: "Close preview" }).click();
  await expect(card.getByTestId("unknown-sender")).toContainText("matches no known attorney");
  await expect(page.getByTestId("email-from")).toHaveText(STRANGER);
  await expect(page.getByTestId("triage-card-customer")).toHaveText("Not attributed");
  await expect(page.getByTestId("triage-card-rating")).toHaveText("No rating");
  await expect(page.getByTestId("triage-card-comment")).toHaveText(`${marker} our downloads are blocked.`);
  // The words are the sender's: no attorney is credited, in the quote or the context.
  await expect(page.getByTestId("triage-card-authorship")).toHaveText("Written by the email sender");
  await expect(page.getByTestId("triage-card").locator(".quote")).not.toContainText(/attorney/i);
  await expect(page.getByTestId("triage-card-what-happened")).not.toContainText(/attorney/i);
  await expect(page.getByTestId("triage-card-transcript")).toHaveCount(0);
  await expect(page.getByTestId("triage-card-excerpt")).toHaveCount(0);
  await expect(page.getByTestId("receipt-state")).toHaveText("No receipt");
  await expect(page.getByTestId("triage-card-title")).toHaveText(`${marker} our downloads are blocked`);
  await capture(page, "email-unknown-sender");

  // The follow-up's card links to the original, whose card lists the follow-up.
  await page.getByRole("link", { name: "Back to Inbox" }).click();
  await followUpRow.locator(".subject").click();
  await expect(card.getByTestId("triage-card-reference")).toHaveText(followUpReference);
  await expect(card.getByTestId("report-source")).toHaveText("Email");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("No rating");
  await expect(card.getByTestId("unknown-sender")).toHaveCount(0);
  await card.getByTestId("follow-up-of").getByRole("link", { name: knownReference }).click();
  await expect(page.getByTestId("triage-card-reference")).toHaveText(knownReference);
  await expect(card.getByTestId("report-source")).toHaveText("Email");
  await expect(card.getByTestId("triage-card-rating")).toHaveText("No rating");
  await expect(card.getByTestId("unknown-sender")).toHaveCount(0);
  await expect(page.getByTestId("triage-card-customer")).toHaveText("Owen Bell");
  await expect(page.getByTestId("triage-card-firm")).toHaveText("Bell & Reed");
  await expect(page.getByTestId("triage-card-authorship")).toHaveText("Written by the attorney, by email");
  // The message is shown as the text it is: its markup is not rendered.
  await expect(page.getByTestId("triage-card-comment")).toHaveText(
    `${marker} every heading in my Word export came out as <b>plain</b> text.`,
  );
  await expect(page.getByTestId("email-subject")).toHaveText("The export lost my headings");
  await expect(page.getByTestId("follow-ups").getByRole("link")).toHaveText([followUpReference]);
  await expect(page.getByTestId("triage-card-comment").locator("b")).toHaveCount(0);
  await capture(page, "email-known-sender");

  // The provider repeats the first event: still one report for that email.
  const body = JSON.stringify({ type: "email.received", data: { email_id: known.emailId } });
  const repeated = await outside.post(WEBHOOK, {
    headers: signedWebhookHeaders({ secret: E2E_WEBHOOK_SECRET, body }),
    data: body,
  });
  expect(repeated.status()).toBe(204);
  const stored = await queryDatabase<{ source: string; rating: string | null; unknown_sender: boolean; receipts: string }>(
    `select p.source, p.rating, p.unknown_sender,
            (select count(*) from receipts r where r.report_id = p.id) as receipts
       from reports p where p.comment like $1 order by p.created_at`,
    [`${marker}%`],
  );
  // Known sender and its follow-up: one receipt each. Unknown sender: none.
  expect(stored).toEqual([
    { source: "email", rating: null, unknown_sender: false, receipts: "1" },
    { source: "email", rating: null, unknown_sender: true, receipts: "0" },
    { source: "email", rating: null, unknown_sender: false, receipts: "1" },
  ]);

  // An attorney sees none of it.
  await actAs(page, "Attorney");
  await page.goto(`/inbox/${unknownReference}`);
  await expect(page.getByTestId("triage-card")).toHaveCount(0);
});
