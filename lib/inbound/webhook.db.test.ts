// The email webhook route receiving `email.received`, against the real local
// Postgres with the demo data seeded and the fake received-email API.
//
// The payloads are the fixtures in ./fixtures, which were CONSTRUCTED FROM
// DOCUMENTATION, NOT CAPTURED (see fixtures/README.md). Nothing here is
// evidence of what the real provider sends. Removes only the reports it made.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { jobs, receipts, reports, type Report } from "@/lib/db/schema";
import { fakeEmailReader, fakeEmailReaderControl } from "@/lib/email/fake-reader";
import { createResendReader } from "@/lib/email/resend-reader";
import { signedWebhookHeaders } from "@/lib/email/sign-for-test";
import { createEmailWebhookHandler } from "@/lib/email/webhook-handler";
import { receiptEventHandlers } from "@/lib/receipts/webhook-events";
import { saveRating } from "@/lib/reports/store";
import { createInboundEmailHandler } from "./webhook-events";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

type EventFixture = { type: string; created_at: string; data: Record<string, unknown> };
type EmailFixture = Record<string, unknown> & { id: string; from: string; subject: string; text: string };

const EVENT = fixture("constructed-email-received-event.json") as EventFixture;
const EMAIL = fixture("constructed-received-email.json") as EmailFixture;

// Reserved addresses that can never receive mail; the fixtures use the same.
const INBOUND = "feedback@in-stride.example";
const KNOWN_ATTORNEY_ID = "a1000000-0000-4000-8000-000000000002";
const KNOWN_FIRM_ID = "f1000000-0000-4000-8000-000000000002";

// Not a secret: the tests sign their own webhook requests with it.
const WEBHOOK_SECRET = `whsec_${Buffer.from("inbound-db-test-not-a-secret").toString("base64")}`;
const WRONG_SECRET = `whsec_${Buffer.from("some-other-signing-value").toString("base64")}`;

let handle: DbHandle;
const made: string[] = [];
let webhook: (request: Request) => Promise<Response>;
/** Every received-email API answer the stubbed provider holds, by email id. */
const mailbox = new Map<string, EmailFixture>();
let fetches: string[] = [];

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
  // The real Resend adapter over a stubbed fetch that answers with the
  // fixture, so the route is exercised from the signed event to the stored
  // report without a network call.
  const reader = createResendReader({
    apiKey: "re_test_placeholder",
    fetch: async (input) => {
      const url = String(input);
      fetches.push(url);
      const email = mailbox.get(url.slice(url.lastIndexOf("/") + 1));
      return email ? Response.json(email) : Response.json({ name: "not_found" }, { status: 404 });
    },
  });
  webhook = createEmailWebhookHandler({
    getSecret: () => WEBHOOK_SECRET,
    getDb: () => handle.db,
    handlers: {
      ...receiptEventHandlers,
      "email.received": createInboundEmailHandler({
        getReader: async () => reader,
        getConfig: () => ({ testInbox: null, inboundAddress: INBOUND }),
      }),
    },
  });
});

beforeEach(() => {
  mailbox.clear();
  fetches = [];
  fakeEmailReaderControl.reset();
});

afterAll(async () => {
  const rows = await handle.db
    .select({ id: reports.id })
    .from(reports)
    .where(inArray(reports.inboundEmailId, [...everyEmailId]));
  const ids = [...made, ...rows.map((row) => row.id)];
  if (ids.length > 0) await handle.db.delete(reports).where(inArray(reports.id, ids));
  await handle.close();
});

const everyEmailId = new Set<string>();

/**
 * The fixture pair as a new email: the event that names it, and the API
 * answer the provider holds for it. Only the id and what `over` names differ
 * from the fixtures.
 */
function arrival(over: { from?: string; subject?: string; text?: string } = {}) {
  const emailId = randomUUID();
  everyEmailId.add(emailId);
  const email: EmailFixture = { ...EMAIL, ...over, id: emailId };
  mailbox.set(emailId, email);
  const event: EventFixture = {
    ...EVENT,
    data: { ...EVENT.data, email_id: emailId, from: email.from, subject: email.subject },
  };
  return { emailId, event };
}

function post(event: unknown, options: { secret?: string; unsigned?: boolean } = {}): Promise<Response> {
  const body = JSON.stringify(event);
  return webhook(
    new Request("https://feedback.example/api/webhooks/email", {
      method: "POST",
      headers: options.unsigned
        ? { "content-type": "application/json" }
        : signedWebhookHeaders({ secret: options.secret ?? WEBHOOK_SECRET, body }),
      body,
    }),
  );
}

/** The answer carries no body at all, so it can carry no report data. */
async function expectEmpty(response: Response, status: number): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.text()).toBe("");
  expect(response.headers.get("content-type")).toBeNull();
}

const reportsFor = (emailId: string): Promise<Report[]> =>
  handle.db.select().from(reports).where(eq(reports.inboundEmailId, emailId));

const receiptCount = async (report: Report) =>
  (await handle.db.select().from(receipts).where(eq(receipts.reportId, report.id))).length;

const jobCount = async (report: Report) =>
  (await handle.db.select().from(jobs).where(eq(jobs.reportId, report.id))).length;

describe("the email webhook receiving an email (real Postgres, constructed fixtures)", () => {
  it("fetches the message the signed event names and creates one report from a matched sender", async () => {
    const { emailId, event } = arrival();

    await expectEmpty(await post(event), 204);

    expect(fetches).toEqual([`https://api.resend.com/emails/receiving/${emailId}`]);
    const [report, ...others] = await reportsFor(emailId);
    expect(others).toEqual([]);
    expect(report).toMatchObject({
      source: "email",
      rating: null,
      comment: "When I export a memo to Word, every heading comes out as plain text.",
      commentSource: "written",
      attorneyId: KNOWN_ATTORNEY_ID,
      firmId: KNOWN_FIRM_ID,
      unknownSender: false,
      emailFrom: "owen.bell@bell-reed.example",
      emailSubject: "The export lost my headings",
      followUpOf: null,
    });
    expect(await receiptCount(report as Report)).toBe(1);
  });

  it("rejects a bad or missing signature without fetching or writing anything", async () => {
    const { emailId, event } = arrival();

    await expectEmpty(await post(event, { secret: WRONG_SECRET }), 401);
    await expectEmpty(await post(event, { unsigned: true }), 401);

    expect(fetches).toEqual([]);
    expect(await reportsFor(emailId)).toEqual([]);
  });

  it("creates nothing when the event is repeated", async () => {
    const { emailId, event } = arrival();

    await expectEmpty(await post(event), 204);
    const [report] = await reportsFor(emailId);
    const before = { receipts: await receiptCount(report as Report), jobs: await jobCount(report as Report) };

    await expectEmpty(await post(event), 204);
    await expectEmpty(await post(event), 204);

    expect(await reportsFor(emailId)).toEqual([report]);
    expect(await receiptCount(report as Report)).toBe(before.receipts);
    expect(await jobCount(report as Report)).toBe(before.jobs);
    // The message was fetched once: a repeat is settled from the database.
    expect(fetches).toHaveLength(1);
  });

  it("keeps an unknown sender's report, flagged, for no firm and with no receipt", async () => {
    const { emailId, event } = arrival({ from: "A Stranger <stranger@unknown-firm.example>" });

    await expectEmpty(await post(event), 204);

    const [report] = await reportsFor(emailId);
    expect(report).toMatchObject({
      source: "email",
      rating: null,
      unknownSender: true,
      attorneyId: null,
      firmId: null,
      emailFrom: "stranger@unknown-firm.example",
      comment: "When I export a memo to Word, every heading comes out as plain text.",
    });
    expect(await receiptCount(report as Report)).toBe(0);
  });

  it("links a follow-up to the report its subject cites and leaves that report unchanged", async () => {
    const { report: original } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "not_good",
      source: "form",
      attorneyId: KNOWN_ATTORNEY_ID,
    });
    made.push(original.id);
    const [before] = await handle.db.select().from(reports).where(eq(reports.id, original.id));

    const { emailId, event } = arrival({
      subject: `Follow-up on ${original.reference}`,
      text: "It happened again today.",
    });
    await expectEmpty(await post(event), 204);

    const [followUp] = await reportsFor(emailId);
    expect(followUp).toMatchObject({
      followUpOf: original.id,
      rating: null,
      comment: "It happened again today.",
      attorneyId: KNOWN_ATTORNEY_ID,
    });
    const [after] = await handle.db.select().from(reports).where(eq(reports.id, original.id));
    expect(after).toEqual(before);
  });

  it("takes who sent it and what it says from the fetched message, not from the event", async () => {
    const { emailId, event } = arrival({ from: "A Stranger <stranger@unknown-firm.example>" });
    // A signed event whose own metadata names a known attorney and a reference.
    const misleading = {
      ...event,
      data: { ...event.data, from: "owen.bell@bell-reed.example", subject: "ESQ-00000000", text: "injected" },
    };

    await expectEmpty(await post(misleading), 204);

    const [report] = await reportsFor(emailId);
    expect(report).toMatchObject({ unknownSender: true, attorneyId: null, emailSubject: "The export lost my headings" });
  });

  it("asks to be sent the event again when the message cannot be fetched", async () => {
    const { emailId, event } = arrival();
    mailbox.delete(emailId);

    await expectEmpty(await post(event), 500);
    expect(await reportsFor(emailId)).toEqual([]);

    // The provider's later retry finds the message.
    mailbox.set(emailId, { ...EMAIL, id: emailId });
    await expectEmpty(await post(event), 204);
    expect(await reportsFor(emailId)).toHaveLength(1);
  });

  it("acknowledges a signed event that names no email, and writes nothing", async () => {
    await expectEmpty(await post({ ...EVENT, data: {} }), 204);
    await expectEmpty(await post({ ...EVENT, data: { email_id: 42 } }), 204);
    expect(fetches).toEqual([]);
  });

  it("works the same through the fake provider the browser checks use", async () => {
    const emailId = `fake-received-${randomUUID()}`;
    everyEmailId.add(emailId);
    fakeEmailReaderControl.receive({
      emailId,
      from: EMAIL.from,
      to: [INBOUND],
      receivedFor: [INBOUND],
      subject: EMAIL.subject,
      text: EMAIL.text,
      html: null,
    });
    const viaFake = createEmailWebhookHandler({
      getSecret: () => WEBHOOK_SECRET,
      getDb: () => handle.db,
      handlers: {
        "email.received": createInboundEmailHandler({
          getReader: async () => fakeEmailReader,
          getConfig: () => ({ testInbox: null, inboundAddress: INBOUND }),
        }),
      },
    });
    const body = JSON.stringify({ ...EVENT, data: { ...EVENT.data, email_id: emailId } });
    const response = await viaFake(
      new Request("https://feedback.example/api/webhooks/email", {
        method: "POST",
        headers: signedWebhookHeaders({ secret: WEBHOOK_SECRET, body }),
        body,
      }),
    );
    await expectEmpty(response, 204);
    expect(await reportsFor(emailId)).toHaveLength(1);
  });
});
