// Inbound email against the real local Postgres with the demo data seeded,
// using the controllable fake for the provider's received-email API. No
// email is received or sent and no provider is called. Removes only the
// reports it made; their receipts and jobs go with them.
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { attorneys, firms, jobs, receipts, reports, type Report } from "@/lib/db/schema";
import { fakeEmailReader, fakeEmailReaderControl } from "@/lib/email/fake-reader";
import type { ReceivedEmail } from "@/lib/email/reader";
import { listInboxReports } from "@/lib/inbox/list";
import { ASSESSMENT_JOB_KINDS, SEND_RECEIPT_JOB } from "@/lib/jobs/kinds";
import { countDistinctFirms } from "@/lib/reports/firms";
import { saveRating } from "@/lib/reports/store";
import { getTriageCard } from "@/lib/triage/store";
import { ingestInboundEmail, type IngestResult } from "./ingest";

let handle: DbHandle;
const made: string[] = [];

// Reserved addresses that can never receive mail. Owen Bell is a seeded
// attorney at Bell & Reed (lib/demo/data.mjs).
const INBOUND = "feedback@in-stride.example";
const KNOWN_SENDER = "owen.bell@bell-reed.example";
const KNOWN_ATTORNEY_ID = "a1000000-0000-4000-8000-000000000002";
const KNOWN_FIRM_ID = "f1000000-0000-4000-8000-000000000002";
const STRANGER = "stranger@unknown-firm.example";

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => {
  fakeEmailReaderControl.reset();
});

afterAll(async () => {
  fakeEmailReaderControl.reset();
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.close();
});

/** Places an email in the fake provider and returns it. */
function received(over: Partial<ReceivedEmail> = {}): ReceivedEmail {
  const email: ReceivedEmail = {
    emailId: randomUUID(),
    from: `Owen Bell <${KNOWN_SENDER}>`,
    to: [INBOUND],
    receivedFor: [INBOUND],
    subject: "The export lost my headings",
    text: "When I export a memo to Word, every heading comes out as plain text.",
    html: null,
    ...over,
  };
  fakeEmailReaderControl.receive(email);
  return email;
}

async function ingest(email: ReceivedEmail): Promise<IngestResult> {
  const result = await ingestInboundEmail(handle.db, {
    reader: fakeEmailReader,
    inboundAddress: INBOUND,
    emailId: email.emailId,
  });
  if (result.status === "created") made.push(result.report.id);
  return result;
}

async function created(email: ReceivedEmail): Promise<Report> {
  const result = await ingest(email);
  if (result.status !== "created") throw new Error(`Expected a report, got ${result.status}.`);
  return result.report;
}

const reportsFor = (email: ReceivedEmail) =>
  handle.db.select().from(reports).where(eq(reports.inboundEmailId, email.emailId));

const jobKinds = async (report: Report) =>
  (await handle.db.select({ kind: jobs.kind }).from(jobs).where(eq(jobs.reportId, report.id)))
    .map((job) => job.kind)
    .sort();

const receiptsOf = (report: Report) =>
  handle.db.select().from(receipts).where(eq(receipts.reportId, report.id));

describe("ingesting an inbound email (real Postgres, fake provider)", () => {
  it("creates one report with no rating, the message as its comment and the source email", async () => {
    const email = received();
    const report = await created(email);

    expect(report).toMatchObject({
      source: "email",
      rating: null,
      comment: "When I export a memo to Word, every heading comes out as plain text.",
      commentSource: "written",
      conversationId: null,
      taskId: null,
      promptId: null,
      inboundEmailId: email.emailId,
      emailFrom: KNOWN_SENDER,
      emailSubject: "The export lost my headings",
      followUpOf: null,
      evidenceVersion: 1,
    });
    expect(report.reference).toMatch(/^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(await reportsFor(email)).toHaveLength(1);
  });

  it("attributes a known attorney's address to that attorney and firm, and queues one receipt", async () => {
    const report = await created(received({ from: `"Bell, Owen" <${KNOWN_SENDER.toUpperCase()}>` }));

    expect(report).toMatchObject({
      attorneyId: KNOWN_ATTORNEY_ID,
      firmId: KNOWN_FIRM_ID,
      unknownSender: false,
    });
    expect(await receiptsOf(report)).toMatchObject([{ state: "queued" }]);
    expect(await jobKinds(report)).toEqual([...ASSESSMENT_JOB_KINDS, SEND_RECEIPT_JOB].sort());
  });

  it("keeps any other sender's report, flagged unknown sender, for no firm and with no receipt", async () => {
    const report = await created(received({ from: `A Stranger <${STRANGER}>` }));

    expect(report).toMatchObject({
      attorneyId: null,
      firmId: null,
      unknownSender: true,
      emailFrom: STRANGER,
      comment: "When I export a memo to Word, every heading comes out as plain text.",
    });
    expect(await receiptsOf(report)).toEqual([]);
    // Assessed like any other report; only the receipt is withheld.
    expect(await jobKinds(report)).toEqual([...ASSESSMENT_JOB_KINDS].sort());
    expect(await countDistinctFirms(handle.db, [report.id])).toBe(0);
  });

  it("treats a sender whose From header holds no address as an unknown sender", async () => {
    const report = await created(received({ from: "Owen Bell" }));
    expect(report).toMatchObject({ unknownSender: true, attorneyId: null, emailFrom: "Owen Bell" });
  });

  it("creates nothing when the same email is ingested again", async () => {
    const email = received();
    const first = await created(email);

    await expect(ingest(email)).resolves.toEqual({ status: "duplicate" });
    await expect(Promise.all([ingest(email), ingest(email)])).resolves.toEqual([
      { status: "duplicate" },
      { status: "duplicate" },
    ]);

    expect(await reportsFor(email)).toHaveLength(1);
    expect(await receiptsOf(first)).toHaveLength(1);
    expect(await jobKinds(first)).toEqual([...ASSESSMENT_JOB_KINDS, SEND_RECEIPT_JOB].sort());
  });

  it("creates one report when the same email is ingested twice at once", async () => {
    const email = received();
    const results = await Promise.all([ingest(email), ingest(email)]);
    expect(results.map((result) => result.status).sort()).toEqual(["created", "duplicate"]);
    expect(await reportsFor(email)).toHaveLength(1);
  });

  it("links a follow-up to the original its subject cites and leaves the original unchanged", async () => {
    const original = await created(received());
    const [before] = await handle.db.select().from(reports).where(eq(reports.id, original.id));

    const followUp = await created(
      received({
        subject: `Re: Follow-up on ${original.reference.toLowerCase()}`,
        text: "It happened again today on a different memo.",
      }),
    );

    expect(followUp.followUpOf).toBe(original.id);
    expect(followUp.reference).not.toBe(original.reference);
    expect(followUp.comment).toBe("It happened again today on a different memo.");
    const [after] = await handle.db.select().from(reports).where(eq(reports.id, original.id));
    expect(after).toEqual(before);

    // Same attorney, same firm: counted once across the two reports.
    expect(await countDistinctFirms(handle.db, [original.id, followUp.id])).toBe(1);
  });

  it("links a follow-up to a report made in Esquire, whoever sends it", async () => {
    const { report: original } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "not_good",
      source: "form",
      attorneyId: KNOWN_ATTORNEY_ID,
    });
    made.push(original.id);

    const fromStranger = await created(
      received({ from: STRANGER, subject: `About ${original.reference}` }),
    );
    expect(fromStranger).toMatchObject({ followUpOf: original.id, unknownSender: true, firmId: null });
    // The unknown sender adds no firm to the original's.
    expect(await countDistinctFirms(handle.db, [original.id, fromStranger.id])).toBe(1);
  });

  it("links a follow-up of a follow-up to the first original", async () => {
    const original = await created(received());
    const second = await created(received({ subject: `Follow-up on ${original.reference}` }));
    const third = await created(received({ subject: `Re: Follow-up on ${second.reference}` }));
    expect(third.followUpOf).toBe(original.id);
  });

  it("is an ordinary new report when the subject cites no known reference", async () => {
    const report = await created(received({ subject: "Follow-up on ESQ-00000000" }));
    expect(report.followUpOf).toBeNull();
  });

  it("stores markup in the message as the text it is, and cuts an over-long message", async () => {
    const report = await created(
      received({ text: `<img src=x onerror=alert(1)> ${"long ".repeat(2000)}`, html: "<p>unused</p>" }),
    );
    expect(report.comment?.startsWith("<img src=x onerror=alert(1)> long long")).toBe(true);
    expect(Array.from(report.comment ?? "")).toHaveLength(4000);
  });

  it("keeps an email with no message as a report with no comment", async () => {
    const report = await created(received({ text: "   ", html: null }));
    expect(report).toMatchObject({ comment: null, commentSource: null, commentedAt: null, rating: null });
  });

  it("ignores an email that was not sent to the inbound address", async () => {
    const email = received({ to: ["someone-else@in-stride.example"], receivedFor: ["someone-else@in-stride.example"] });
    await expect(ingest(email)).resolves.toEqual({ status: "not_addressed" });
    expect(await reportsFor(email)).toEqual([]);
  });

  it("accepts the inbound address in either the delivery list or the To header, in any case", async () => {
    const byDelivery = received({ to: ["Feedback <alias@elsewhere.example>"], receivedFor: [INBOUND.toUpperCase()] });
    const byHeader = received({ to: [`Esquire Feedback <${INBOUND}>`], receivedFor: [] });
    expect((await ingest(byDelivery)).status).toBe("created");
    expect((await ingest(byHeader)).status).toBe("created");
  });

  it("creates nothing when the provider has no such email, or cannot be asked", async () => {
    const unknownId = randomUUID();
    await expect(
      ingestInboundEmail(handle.db, { reader: fakeEmailReader, inboundAddress: INBOUND, emailId: unknownId }),
    ).resolves.toEqual({ status: "missing" });

    const email = received();
    fakeEmailReaderControl.failNext(1);
    await expect(ingest(email)).rejects.toThrow("scripted failure");
    expect(await reportsFor(email)).toEqual([]);
    // The provider's retry then succeeds.
    expect((await ingest(email)).status).toBe("created");
  });

  it("refuses to ingest anything while no inbound address is configured", async () => {
    const email = received();
    await expect(
      ingestInboundEmail(handle.db, { reader: fakeEmailReader, inboundAddress: null, emailId: email.emailId }),
    ).rejects.toThrow("INBOUND_EMAIL_ADDRESS");
    expect(await reportsFor(email)).toEqual([]);
  });
});

describe("an emailed report as staff read it (real Postgres)", () => {
  it("lists it in the Inbox with its source, no rating, the unknown-sender flag and the original it follows", async () => {
    const original = await created(received());
    const followUp = await created(
      received({ from: STRANGER, subject: `Follow-up on ${original.reference}`, text: "Me too." }),
    );

    const listed = await listInboxReports(handle.db);
    expect(listed.find((row) => row.reference === original.reference)).toMatchObject({
      source: "email",
      rating: null,
      comment: "When I export a memo to Word, every heading comes out as plain text.",
      attorneyName: "Owen Bell",
      firmName: "Bell & Reed",
      unknownSender: false,
      followUpOf: null,
    });
    expect(listed.find((row) => row.reference === followUp.reference)).toMatchObject({
      source: "email",
      rating: null,
      attorneyName: null,
      firmName: null,
      unknownSender: true,
      followUpOf: original.reference,
    });
  });

  it("shows on the card the source, the sender and subject, and no rating, excerpt or trigger", async () => {
    const report = await created(received({ from: `A Stranger <${STRANGER}>` }));
    const card = await getTriageCard(handle.db, report.reference);

    expect(card).toMatchObject({
      source: "email",
      rating: null,
      customerName: null,
      firmName: null,
      comment: "When I export a memo to Word, every heading comes out as plain text.",
      commentAuthorship: "written",
      excerpt: [],
      trigger: null,
      unknownSender: true,
      emailFrom: STRANGER,
      emailSubject: "The export lost my headings",
      followUpOf: null,
      followUps: [],
    });
  });

  it("links a follow-up's card to the original, and lists the follow-ups on the original's card", async () => {
    const original = await created(received());
    const first = await created(received({ subject: `Follow-up on ${original.reference}` }));
    const second = await created(received({ subject: `Re: Follow-up on ${original.reference}` }));

    const followUpCard = await getTriageCard(handle.db, first.reference);
    expect(followUpCard).toMatchObject({ followUpOf: original.reference, followUps: [] });

    const originalCard = await getTriageCard(handle.db, original.reference);
    expect(originalCard?.followUpOf).toBeNull();
    expect(originalCard?.followUps.map((followUp) => followUp.reference)).toEqual([
      first.reference,
      second.reference,
    ]);
  });

  it("gives a report made in Esquire its source and no email details", async () => {
    const { report } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "fine",
      source: "form",
      attorneyId: KNOWN_ATTORNEY_ID,
    });
    made.push(report.id);
    expect(await getTriageCard(handle.db, report.reference)).toMatchObject({
      source: "form",
      rating: "fine",
      unknownSender: false,
      emailFrom: null,
      emailSubject: null,
      followUpOf: null,
      followUps: [],
    });
  });
});

describe("the rules the database keeps for emailed reports (real Postgres)", () => {
  const base = () => ({ reference: `ESQ-${randomUUID().slice(0, 8).toUpperCase().replace(/[ILOU]/g, "0")}`, submissionKey: randomUUID() });

  it("refuses a report made in Esquire without a rating", async () => {
    await expect(handle.db.insert(reports).values({ ...base(), source: "form" })).rejects.toThrow();
  });

  it("refuses an unknown sender attributed to a firm, and a second report for one email", async () => {
    const [firm] = await handle.db.select().from(firms).where(eq(firms.id, KNOWN_FIRM_ID));
    await expect(
      handle.db.insert(reports).values({
        ...base(),
        source: "email",
        inboundEmailId: randomUUID(),
        unknownSender: true,
        firmId: firm?.id,
      }),
    ).rejects.toThrow();

    const email = received();
    await created(email);
    await expect(
      handle.db.insert(reports).values({ ...base(), source: "email", inboundEmailId: email.emailId }),
    ).rejects.toThrow();
  });

  it("still has the seeded attorney the tests match", async () => {
    const [attorney] = await handle.db
      .select({ id: attorneys.id, firmId: attorneys.firmId })
      .from(attorneys)
      .where(and(eq(attorneys.email, KNOWN_SENDER)));
    expect(attorney).toEqual({ id: KNOWN_ATTORNEY_ID, firmId: KNOWN_FIRM_ID });
  });
});
