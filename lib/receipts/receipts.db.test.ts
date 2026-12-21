// Receipts against the real local Postgres with the demo data seeded, using
// the controllable fake for the email provider. No email is sent and no
// provider is called. Removes only the conversations and reports it made;
// their receipts and jobs go with them.
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findPersona, type Persona } from "@/lib/access/persona";
import type { Classifier } from "@/lib/ai/classifier";
import { fakeTagger, fakeTaggerControl } from "@/lib/ai/fake-tagger";
import { appendMessage, classifyLatestTurn } from "@/lib/conversations/store";
import { connect, type DbHandle } from "@/lib/db/client";
import { attorneys, conversations, jobs, receipts, reports, type Report } from "@/lib/db/schema";
import type { EmailConfig } from "@/lib/email/config";
import { fakeEmailControl, fakeEmailSender } from "@/lib/email/fake-sender";
import { signedWebhookHeaders } from "@/lib/email/sign-for-test";
import { createEmailWebhookHandler } from "@/lib/email/webhook-handler";
import { getChangeToken } from "@/lib/inbox/rows";
import { PROPOSE_TAGS_JOB, SEND_RECEIPT_JOB } from "@/lib/jobs/kinds";
import { enqueueJob, retryJob, runDueJobs, type JobHandlers } from "@/lib/jobs/runner";
import { addComment, saveRating, setComment } from "@/lib/reports/store";
import { createProposeTagsHandler } from "@/lib/tags/propose-job";
import { addReportTag } from "@/lib/tags/store";
import { addInternalComment, addInternalUpvote, escalate } from "@/lib/triage/internal";
import { createSendReceiptHandler } from "./send-job";
import { getCardReceipt, queueReceipt } from "./store";
import type { CardReceipt } from "./view";
import { receiptEventHandlers } from "./webhook-events";

let handle: DbHandle;
const madeConversations: string[] = [];
const attorney = findPersona("attorney") as Persona;
const start = new Date("2026-12-20T10:00:00.000Z");
const after = (seconds: number) => new Date(start.getTime() + seconds * 1000);

// Reserved addresses that can never receive mail. The tests never read the
// real settings.
const TEST_INBOX = "test-inbox@in-stride.example";
const INBOUND = "feedback@in-stride.example";
const CONFIGURED: EmailConfig = { testInbox: TEST_INBOX, inboundAddress: INBOUND };

// Not a secret: the tests sign their own webhook requests with it.
const WEBHOOK_SECRET = `whsec_${Buffer.from("receipts-db-test-not-a-secret").toString("base64")}`;

const handlersWith = (config: EmailConfig): JobHandlers => ({
  [SEND_RECEIPT_JOB]: createSendReceiptHandler({
    getSender: async () => fakeEmailSender,
    getConfig: () => config,
  }),
});

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => {
  fakeEmailControl.reset();
  fakeTaggerControl.reset();
});

afterEach(async () => {
  fakeEmailControl.reset();
  fakeTaggerControl.reset();
  if (madeConversations.length > 0) {
    await handle.db.delete(reports).where(inArray(reports.conversationId, madeConversations));
    await handle.db.delete(conversations).where(inArray(conversations.id, madeConversations));
    madeConversations.length = 0;
  }
});

afterAll(() => handle.close());

function newConversation(): string {
  const id = randomUUID();
  madeConversations.push(id);
  return id;
}

/** A form report from the seeded attorney, with its jobs due from `start` by default. */
async function newReport(due = start): Promise<Report> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: newConversation(),
    attorneyId: attorney.attorneyId ?? undefined,
  });
  await handle.db.update(jobs).set({ runAt: due }).where(eq(jobs.reportId, report.id));
  return report;
}

/** Uses the Inbox at `now`: runs this report's due receipt job. */
const useInbox = (report: Report, now: Date, config: EmailConfig = CONFIGURED) =>
  runDueJobs(handle.db, handlersWith(config), { now, reportId: report.id });

const cardReceipt = async (report: Report) =>
  (await getCardReceipt(handle.db, report.reference)) as CardReceipt;

const receiptRows = (report: Report) =>
  handle.db.select().from(receipts).where(eq(receipts.reportId, report.id));

const receiptJobs = (report: Report) =>
  handle.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, SEND_RECEIPT_JOB)));

/** The emails the fake provider accepted for this report. */
const sentFor = (report: Report) =>
  fakeEmailControl.sent().filter((email) => email.subject.includes(report.reference));

/** The provider's id for this report's receipt, once accepted. */
async function providerEmailId(report: Report): Promise<string> {
  const [row] = await receiptRows(report);
  if (!row?.providerEmailId) throw new Error("The receipt has not been accepted.");
  return row.providerEmailId;
}

const webhook = createEmailWebhookHandler({
  getSecret: () => WEBHOOK_SECRET,
  getDb: () => handle.db,
  handlers: receiptEventHandlers,
});

/** A webhook request as the provider would send it, signed unless told otherwise. */
function webhookRequest(
  event: unknown,
  options: { secret?: string; signedAt?: Date; tamper?: (body: string) => string } = {},
): Request {
  const body = JSON.stringify(event);
  const headers = signedWebhookHeaders({
    secret: options.secret ?? WEBHOOK_SECRET,
    body,
    now: options.signedAt,
  });
  return new Request("https://in-stride.example/api/webhooks/email", {
    method: "POST",
    headers,
    body: options.tamper ? options.tamper(body) : body,
  });
}

const providerEvent = (type: string, emailId: string) => ({
  type,
  created_at: new Date().toISOString(),
  data: { email_id: emailId, to: [TEST_INBOX], subject: "Thank you for your feedback" },
});

/** Sends a provider event; checks the answer has no body. Returns the status. */
async function deliver(request: Request): Promise<number> {
  const response = await webhook(request);
  expect(await response.text()).toBe("");
  return response.status;
}

describe("one receipt per report (real Postgres, email fake)", () => {
  it("is queued with the report, once however often the rating is retried", async () => {
    const input = {
      submissionKey: randomUUID(),
      rating: "fine",
      source: "form",
      conversationId: newConversation(),
      attorneyId: attorney.attorneyId ?? undefined,
    } as const;
    const { report } = await saveRating(handle.db, input);
    await saveRating(handle.db, input);
    await saveRating(handle.db, input);

    expect(await receiptRows(report)).toHaveLength(1);
    const queued = await receiptJobs(report);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ state: "pending", attempts: 0 });
    expect(await cardReceipt(report)).toMatchObject({ state: "queued", failedAttempts: 0, error: null });
    expect(sentFor(report)).toHaveLength(0);
  });

  it("goes to the test inbox, not to the attorney's address, and is accepted by the provider", async () => {
    const report = await newReport();
    const [seeded] = await handle.db
      .select({ email: attorneys.email })
      .from(attorneys)
      .where(eq(attorneys.id, attorney.attorneyId as string));

    await useInbox(report, start);

    const sent = sentFor(report);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(TEST_INBOX);
    expect(seeded?.email).toBeTruthy();
    expect(sent[0]?.to).not.toBe(seeded?.email);
    expect(sent[0]?.idempotencyKey).toBe(`receipt/${report.id}`);
    expect(await cardReceipt(report)).toMatchObject({ state: "accepted" });
  });

  it("is still one after a comment that arrives before the receipt is sent", async () => {
    const report = await newReport();
    await setComment(handle.db, {
      reference: report.reference,
      comment: "The Word file lost every heading.",
      source: "written",
    });
    await useInbox(report, start);
    await useInbox(report, after(60));

    expect(await receiptRows(report)).toHaveLength(1);
    expect(await receiptJobs(report)).toHaveLength(1);
    expect(sentFor(report)).toHaveLength(1);
  });

  it("is still one after a comment that arrives once the receipt was sent", async () => {
    const report = await newReport();
    await useInbox(report, start);
    await setComment(handle.db, {
      reference: report.reference,
      comment: "The Word file lost every heading.",
      source: "written",
    });
    // The same comment again, as a repeated request would send it.
    await setComment(handle.db, {
      reference: report.reference,
      comment: "The Word file lost every heading.",
      source: "written",
    });
    await useInbox(report, after(60));

    expect(await receiptRows(report)).toHaveLength(1);
    expect(await receiptJobs(report)).toHaveLength(1);
    expect(sentFor(report)).toHaveLength(1);
    expect(await cardReceipt(report)).toMatchObject({ state: "accepted" });
  });

  it("is still one after a reassessment and after a staff retry of the tagging job", async () => {
    const report = await newReport();
    await useInbox(report, start);

    // A reassessment is another propose-tags job for the report.
    await enqueueJob(handle.db, { kind: PROPOSE_TAGS_JOB, reportId: report.id, now: after(10) });
    // The tagging job fails outright and a triager retries it.
    const failing: JobHandlers = {
      ...handlersWith(CONFIGURED),
      [PROPOSE_TAGS_JOB]: async () => {
        throw new Error("The tagging model is down.");
      },
    };
    for (let hour = 1; hour <= 5; hour += 1) {
      await runDueJobs(handle.db, failing, { now: after(hour * 3600), reportId: report.id });
    }
    const failed = await handle.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.reportId, report.id), eq(jobs.state, "failed")));
    expect(failed.length).toBeGreaterThan(0);
    for (const job of failed) {
      expect(await retryJob(handle.db, job.id, { now: after(7 * 3600) })).not.toBeNull();
    }
    await runDueJobs(handle.db, failing, { now: after(7 * 3600), reportId: report.id });

    expect(await receiptRows(report)).toHaveLength(1);
    expect(await receiptJobs(report)).toHaveLength(1);
    expect(sentFor(report)).toHaveLength(1);
  });

  it("is still one after a late comment's reassessment has run, failed and been retried by hand", async () => {
    const report = await newReport();
    const everyJob: JobHandlers = {
      ...handlersWith(CONFIGURED),
      [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => fakeTagger),
    };
    const runAll = (now: Date) => runDueJobs(handle.db, everyJob, { now, reportId: report.id });
    // The rating-only assessment and the receipt both finish first.
    await runAll(start);
    expect(await cardReceipt(report)).toMatchObject({ state: "accepted" });

    // The late comment writes a reassessment, which keeps failing.
    fakeTaggerControl.setScript([], { fail: true });
    const commented = await setComment(handle.db, {
      reference: report.reference,
      comment: "The Word file lost every heading.",
      source: "written",
    });
    expect(commented).toMatchObject({ status: "saved", created: true });
    const reassessments = await handle.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, PROPOSE_TAGS_JOB)));
    expect(reassessments).toHaveLength(2);
    // Each due job is made due again, as if its wait had passed.
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
      await runAll(after(attempt * 3600));
    }
    const [failed] = await handle.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.reportId, report.id), eq(jobs.state, "failed")));
    expect(failed).toMatchObject({ kind: PROPOSE_TAGS_JOB, attempts: 5 });

    expect(await receiptRows(report)).toHaveLength(1);
    expect(await receiptJobs(report)).toHaveLength(1);
    expect(sentFor(report)).toHaveLength(1);

    // A staff member retries the failed job, and it succeeds.
    fakeTaggerControl.reset();
    expect(await retryJob(handle.db, failed?.id as string, { now: after(7 * 3600) })).not.toBeNull();
    expect((await runAll(after(7 * 3600))).ran).toBe(1);

    expect(await receiptRows(report)).toHaveLength(1);
    const [receiptJob, ...others] = await receiptJobs(report);
    expect(others).toHaveLength(0);
    expect(receiptJob).toMatchObject({ state: "done", attempts: 1 });
    expect(sentFor(report)).toHaveLength(1);
    expect(await cardReceipt(report)).toMatchObject({ state: "accepted" });
  });

  it("stops after a lost response if a manual retry runs after the provider forgets its key", async () => {
    const report = await newReport();
    const lostResponse = createSendReceiptHandler({
      getConfig: () => CONFIGURED,
      getSender: async () => ({
        async send(message) {
          await fakeEmailSender.send(message);
          throw new Error("The acceptance response timed out.");
        },
      }),
    });

    for (let hour = 0; hour < 5; hour++) {
      await runDueJobs(handle.db, { [SEND_RECEIPT_JOB]: lostResponse }, {
        now: after(hour * 3600), reportId: report.id,
      });
    }
    expect(sentFor(report)).toHaveLength(1);
    expect((await cardReceipt(report)).state).toBe("failed");

    // Staff retry in time, but the Inbox is not used again until the next day.
    const [job] = await receiptJobs(report);
    expect(await retryJob(handle.db, job!.id, { now: after(6 * 3600) })).not.toBeNull();
    fakeEmailControl.reset();
    await useInbox(report, after(24 * 3600));

    expect(sentFor(report)).toHaveLength(0);
    expect(await cardReceipt(report)).toMatchObject({
      state: "failed",
      error: expect.stringContaining("duplicate"),
    });
  });

  it("is not sent again when its job runs a second time, or when another send job is written for the report", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const acceptedAs = await providerEmailId(report);

    // Asking for the receipt again writes nothing.
    expect(await queueReceipt(handle.db, report.id)).toBe(false);
    expect(await receiptJobs(report)).toHaveLength(1);

    // Even a stray second job, written past that guard, sends nothing.
    await enqueueJob(handle.db, { kind: SEND_RECEIPT_JOB, reportId: report.id, now: after(10) });
    const { ran } = await useInbox(report, after(20));

    expect(ran).toBe(1);
    expect(sentFor(report)).toHaveLength(1);
    expect(await providerEmailId(report)).toBe(acceptedAs);
    expect(await cardReceipt(report)).toMatchObject({ state: "accepted" });
  });

  it("cannot be given a second row: the database refuses it", async () => {
    const report = await newReport();
    const refused = await handle.db
      .insert(receipts)
      .values({ reportId: report.id })
      .then(
        () => null,
        (error: unknown) => error as { cause?: { constraint?: string } },
      );
    expect(refused?.cause?.constraint).toBe("receipts_report_unique");
    expect(await receiptRows(report)).toHaveLength(1);
  });
});

describe("what a receipt says (real Postgres, email fake)", () => {
  const SUGGESTIONS = {
    terrible: "Pelican-suggestion: it was unusable.",
    not_good: "Pelican-suggestion: two files were skipped.",
    fine: "Pelican-suggestion: it was fine.",
    great: "Pelican-suggestion: it was great.",
  };
  const TRIGGER_REASON = "Heron-reason: Esquire acknowledged skipping two files.";
  const COMMENT = "Osprey-comment: two files were skipped and it cost me an afternoon.";
  const INTERNAL_COMMENT = "Zebra-note: same root cause as the ingestion timeout.";
  const ESCALATION_REASON = "Walrus-reason: the firm's trial ends on Friday.";

  const classifier: Classifier = {
    async classifyTurn() {
      return {
        outcome: "correction_begun",
        taskId: null,
        newTaskTitle: "Evidence matrix",
        reason: TRIGGER_REASON,
        suggestions: SUGGESTIONS,
      };
    },
  };

  /** A prompt report with a comment and every kind of internal material on its card. */
  async function reportWithEverything(): Promise<Report> {
    const conversationId = newConversation();
    await appendMessage(handle.db, {
      id: randomUUID(),
      conversationId,
      role: "user",
      content: "Why were two files skipped?",
    });
    await appendMessage(handle.db, {
      id: randomUUID(),
      conversationId,
      role: "assistant",
      content: "You're right. I'm correcting that now.",
    });
    const turn = await classifyLatestTurn(handle.db, classifier, conversationId);
    if (!turn.prompt) throw new Error("The turn should have earned a feedback prompt.");
    const { report } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "terrible",
      source: "prompt",
      conversationId,
      promptId: turn.prompt.id,
      attorneyId: attorney.attorneyId ?? undefined,
    });
    await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));

    const added = await addComment(handle.db, {
      reference: report.reference,
      conversationId,
      comment: COMMENT,
      basis: "own",
    });
    expect(added.status).toBe("saved");
    const on = { reference: report.reference, personaId: "triager" } as const;
    await addInternalComment(handle.db, { ...on, body: INTERNAL_COMMENT });
    await addInternalUpvote(handle.db, on);
    await addInternalUpvote(handle.db, { ...on, personaId: "product_owner" });
    await escalate(handle.db, { ...on, reason: ESCALATION_REASON });
    await addReportTag(handle.db, { ...on, tagId: "incomplete_work" });
    return report;
  }

  it("is thanks, the reference and a link that starts an email citing it", async () => {
    const report = await newReport();
    await useInbox(report, start);

    const [email] = sentFor(report);
    expect(email?.subject).toBe(`Thank you for your feedback (${report.reference})`);
    expect(email?.text).toBe(
      [
        "Thank you for your feedback on Esquire.",
        `Your reference is ${report.reference}.`,
        `To follow up, email ${INBOUND} and cite the reference in the subject: mailto:${INBOUND}?subject=Follow-up%20on%20${report.reference}`,
      ].join("\n\n"),
    );
    expect(email?.html).toContain(
      `<a href="mailto:${INBOUND}?subject=Follow-up%20on%20${report.reference}">`,
    );
    expect(email?.html).toMatch(/^<p>Thank you for your feedback on Esquire\.<\/p>/);
  });

  it("repeats no rating, comment, tag, trigger reason, internal comment, upvote or escalation", async () => {
    const report = await reportWithEverything();
    await useInbox(report, start);

    const [email] = sentFor(report);
    expect(email).toBeDefined();
    const rendered = `${email?.subject}\n${email?.text}\n${email?.html}`.toLowerCase();
    const forbidden = [
      // The rating, as stored and as shown.
      "terrible",
      "rating",
      "rated",
      // The comment, and the suggestions it could have come from.
      COMMENT,
      "osprey",
      "afternoon",
      "pelican",
      // Tags.
      "incomplete work",
      "incomplete_work",
      "tag",
      // Why Esquire asked.
      TRIGGER_REASON,
      "heron",
      "correction",
      // Internal comments, internal upvotes and the escalation.
      INTERNAL_COMMENT,
      "zebra",
      "ingestion",
      "upvote",
      "vote",
      ESCALATION_REASON,
      "walrus",
      "escalat",
      "urgent",
      "tomas reyes",
      "ingrid solberg",
      // Who the attorney is, and what was said in the conversation.
      "maya",
      "northline",
      "skipped",
    ];
    for (const word of forbidden) expect(rendered).not.toContain(word.toLowerCase());
    // What it does say is still there.
    expect(rendered).toContain(report.reference.toLowerCase());
    expect(rendered).toContain("thank you");
  });
});

describe("a receipt's honest state (real Postgres, email fake)", () => {
  it("is not sent, and says so, when no test inbox is configured", async () => {
    const report = await newReport();
    const { ran } = await useInbox(report, start, { testInbox: null, inboundAddress: INBOUND });

    expect(ran).toBe(1);
    expect(sentFor(report)).toHaveLength(0);
    expect(await cardReceipt(report)).toMatchObject({
      state: "not_sent",
      notSentReason: "no_test_inbox",
    });
    // Configuring an inbox later does not send it behind anyone's back.
    await useInbox(report, after(60));
    expect(sentFor(report)).toHaveLength(0);
    const [job] = await receiptJobs(report);
    expect(job).toMatchObject({ state: "done", attempts: 1 });
  });

  it("is not sent, and says so, when there is no address to follow up to", async () => {
    const report = await newReport();
    await useInbox(report, start, { testInbox: TEST_INBOX, inboundAddress: null });

    expect(sentFor(report)).toHaveLength(0);
    expect(await cardReceipt(report)).toMatchObject({
      state: "not_sent",
      notSentReason: "no_inbound_address",
    });
  });

  it("stays queued while the provider fails, is failed after the last attempt, and is accepted once a retry succeeds", async () => {
    const report = await newReport();
    fakeEmailControl.setScript([], { fail: true });

    await useInbox(report, start);
    expect(await cardReceipt(report)).toEqual<CardReceipt>({
      state: "queued",
      notSentReason: null,
      failedAttempts: 1,
      maxAttempts: 5,
      error: "Fake email provider: scripted failure.",
    });

    for (let hour = 1; hour <= 4; hour += 1) await useInbox(report, after(hour * 3600));
    expect(await cardReceipt(report)).toEqual<CardReceipt>({
      state: "failed",
      notSentReason: null,
      failedAttempts: 5,
      maxAttempts: 5,
      error: "Fake email provider: scripted failure.",
    });
    expect(sentFor(report)).toHaveLength(0);
    // Failed is final until someone retries: more use of the Inbox sends nothing.
    expect((await useInbox(report, after(6 * 3600))).ran).toBe(0);

    // The provider is back and the job is retried.
    fakeEmailControl.setScript([]);
    const [job] = await receiptJobs(report);
    await retryJob(handle.db, job?.id as string, { now: after(7 * 3600) });
    expect(await cardReceipt(report)).toMatchObject({ state: "queued", failedAttempts: 0, error: null });
    await useInbox(report, after(7 * 3600));

    expect(await cardReceipt(report)).toMatchObject({ state: "accepted", failedAttempts: 0, error: null });
    expect(sentFor(report)).toHaveLength(1);
    expect(await receiptRows(report)).toHaveLength(1);
  });

  it("is never delivered or bounced by sending alone", async () => {
    const report = await newReport();
    await useInbox(report, start);
    await useInbox(report, after(3600));
    await useInbox(report, after(7200));

    expect((await cardReceipt(report)).state).toBe("accepted");
  });

  it("has no receipt to show for a report that was never given one", async () => {
    const report = await newReport();
    await handle.db.delete(receipts).where(eq(receipts.reportId, report.id));

    expect(await cardReceipt(report)).toMatchObject({ state: "none" });
    expect(await getCardReceipt(handle.db, "ESQ-00000000")).toBeNull();
    expect(await getCardReceipt(handle.db, "not a reference")).toBeNull();
  });
});

describe("the email provider's webhook (real Postgres)", () => {
  it("ignores an unknown event while a worker is still acquiring the sender", async () => {
    const report = await newReport(new Date());
    let status: number | undefined;
    const preparing = createSendReceiptHandler({
      getConfig: () => CONFIGURED,
      getSender: async () => {
        status = await deliver(webhookRequest(providerEvent("email.bounced", randomUUID())));
        return fakeEmailSender;
      },
    });
    await runDueJobs(handle.db, { [SEND_RECEIPT_JOB]: preparing }, { reportId: report.id });
    expect(status).toBe(204);
    expect((await cardReceipt(report)).state).toBe("accepted");
  });

  it.each(["delivered", "bounced"])("asks for a retry if %s arrives before acceptance is saved", async (outcome) => {
    const report = await newReport(new Date());
    const event = providerEvent(`email.${outcome}`, randomUUID());
    let earlyStatus: number | undefined;
    const sending = createSendReceiptHandler({
      getConfig: () => CONFIGURED,
      getSender: async () => ({
        async send() {
          earlyStatus = await deliver(webhookRequest(event));
          return { providerEmailId: event.data.email_id };
        },
      }),
    });
    await runDueJobs(handle.db, { [SEND_RECEIPT_JOB]: sending }, { reportId: report.id });
    expect(earlyStatus).toBe(500);
    expect((await cardReceipt(report)).state).toBe("accepted");
    expect(await deliver(webhookRequest(event))).toBe(204);
    expect((await cardReceipt(report)).state).toBe(outcome);
  });

  it.each(["delivered", "bounced"])("redelivers %s after a timeout, backoff and idempotent retry", async (outcome) => {
    const now = new Date();
    const known = await newReport(now);
    await useInbox(known, now);
    const report = await newReport(now);
    const timedOut = createSendReceiptHandler({
      getConfig: () => CONFIGURED,
      getSender: async () => ({
        async send(message) {
          await fakeEmailSender.send(message);
          throw new Error("The acceptance response timed out.");
        },
      }),
    });
    await runDueJobs(handle.db, { [SEND_RECEIPT_JOB]: timedOut }, { now, reportId: report.id });
    expect(await cardReceipt(report)).toMatchObject({ state: "queued", failedAttempts: 1 });
    const event = providerEvent(`email.${outcome}`, sentFor(report)[0]!.providerEmailId);
    const other = providerEvent("email.delivered", await providerEmailId(known));
    expect(await deliver(webhookRequest(other))).toBe(204);
    expect((await cardReceipt(known)).state).toBe("delivered");
    expect(await deliver(webhookRequest(event))).toBe(500);

    await useInbox(report, new Date(now.getTime() + 60_000));
    expect(sentFor(report)).toHaveLength(1);
    expect((await cardReceipt(report)).state).toBe("accepted");
    expect(await deliver(webhookRequest(event))).toBe(204);
    expect((await cardReceipt(report)).state).toBe(outcome);
  });

  it("refreshes an open report for delivery and bounce but not repeated events", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const token = () => getChangeToken(handle.db, report.reference);
    const emailId = await providerEmailId(report);
    const accepted = await token();
    await deliver(webhookRequest(providerEvent("email.delivered", emailId)));
    const delivered = await token();
    expect(delivered).not.toBe(accepted);
    await deliver(webhookRequest(providerEvent("email.delivered", emailId)));
    expect(await token()).toBe(delivered);
    await deliver(webhookRequest(providerEvent("email.bounced", emailId)));
    expect(await token()).not.toBe(delivered);
  });

  it("marks an accepted receipt delivered on a signed delivery event, and a repeat changes nothing", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const event = providerEvent("email.delivered", await providerEmailId(report));

    expect(await deliver(webhookRequest(event))).toBe(204);
    expect((await cardReceipt(report)).state).toBe("delivered");
    const [first] = await receiptRows(report);

    expect(await deliver(webhookRequest(event))).toBe(204);
    const [second] = await receiptRows(report);
    expect(second).toEqual(first);
    expect(await receiptRows(report)).toHaveLength(1);
  });

  it("marks an accepted receipt bounced on a signed bounce event", async () => {
    const report = await newReport();
    await useInbox(report, start);

    expect(await deliver(webhookRequest(providerEvent("email.bounced", await providerEmailId(report))))).toBe(204);
    expect((await cardReceipt(report)).state).toBe("bounced");
  });

  it("lets a bounce replace a delivery, and nothing replace a bounce", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const emailId = await providerEmailId(report);

    await deliver(webhookRequest(providerEvent("email.delivered", emailId)));
    await deliver(webhookRequest(providerEvent("email.bounced", emailId)));
    expect((await cardReceipt(report)).state).toBe("bounced");
    await deliver(webhookRequest(providerEvent("email.delivered", emailId)));
    expect((await cardReceipt(report)).state).toBe("bounced");
  });

  it("refuses a bad signature and changes nothing", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const event = providerEvent("email.delivered", await providerEmailId(report));
    const [before] = await receiptRows(report);
    const otherSecret = `whsec_${Buffer.from("some other secret").toString("base64")}`;

    const unsigned = new Request("https://in-stride.example/api/webhooks/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    });
    const refusals = [
      unsigned,
      webhookRequest(event, { secret: otherSecret }),
      // Signed, then altered on the way.
      webhookRequest(providerEvent("email.bounced", "someone-elses-email"), {
        tamper: () => JSON.stringify(event),
      }),
      // A real signature, replayed after it went stale.
      webhookRequest(event, { signedAt: new Date(Date.now() - 10 * 60_000) }),
    ];
    for (const request of refusals) expect(await deliver(request)).toBe(401);

    expect(await receiptRows(report)).toEqual([before]);
    expect((await cardReceipt(report)).state).toBe("accepted");
  });

  it("refuses everything when no signing secret is configured", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const event = providerEvent("email.delivered", await providerEmailId(report));
    const unconfigured = createEmailWebhookHandler({
      getSecret: () => undefined,
      getDb: () => handle.db,
      handlers: receiptEventHandlers,
    });

    const response = await unconfigured(webhookRequest(event));

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect((await cardReceipt(report)).state).toBe("accepted");
  });

  it("acknowledges and ignores a signed event it has no handler for, or about an email that is not ours", async () => {
    const report = await newReport();
    await useInbox(report, start);
    const emailId = await providerEmailId(report);
    const [before] = await receiptRows(report);

    expect(await deliver(webhookRequest(providerEvent("email.opened", emailId)))).toBe(204);
    expect(await deliver(webhookRequest(providerEvent("constructor", emailId)))).toBe(204);
    expect(await deliver(webhookRequest(providerEvent("email.delivered", "not-one-of-ours")))).toBe(204);
    expect(await deliver(webhookRequest({ type: "email.delivered", data: {} }))).toBe(204);
    expect(await deliver(webhookRequest({ type: "email.delivered" }))).toBe(204);

    expect(await receiptRows(report)).toEqual([before]);
  });

  it("answers a signed body that is not an event with 400 and nothing else", async () => {
    expect(await deliver(webhookRequest("just a string"))).toBe(400);
    expect(await deliver(webhookRequest({ data: { email_id: "x" } }))).toBe(400);
  });

  it("never marks a receipt delivered that the provider has not accepted", async () => {
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    const report = await newReport(yesterday);
    // Neither an idle job nor an expired attempt warrants redelivery.
    expect(await deliver(webhookRequest(providerEvent("email.delivered", report.id)))).toBe(204);
    fakeEmailControl.setScript([], { fail: true });
    await useInbox(report, yesterday);

    expect(await deliver(webhookRequest(providerEvent("email.delivered", `receipt/${report.id}`)))).toBe(204);
    expect(await deliver(webhookRequest(providerEvent("email.delivered", report.id)))).toBe(204);
    expect((await cardReceipt(report)).state).toBe("queued");
  });
});
