// Feedback group proposals, approval and counts against the real local
// Postgres with the demo data seeded, using the controllable fake for the
// grouping model. The fake answers as scripted, so these tests are evidence of
// storing, counting, holding and linking only. They are not evidence of how
// the real model classifies or groups a report.
// Removes only the reports and groups it made.
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeGrouper, fakeGrouperControl } from "@/lib/ai/fake-grouper";
import type { Grouper, GrouperInput } from "@/lib/ai/grouper";
import { buildGrouperInput } from "@/lib/ai/openai-grouper";
import { buildTaggerInput } from "@/lib/ai/openai-tagger";
import { createProposeTagsHandler } from "@/lib/tags/propose-job";
import { connect, type DbHandle } from "@/lib/db/client";
import {
  feedbackGroups,
  groupProposals,
  jobs,
  reportGroupings,
  reports,
  type Report,
} from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { fakeEmailReader, fakeEmailReaderControl } from "@/lib/email/fake-reader";
import type { ReceivedEmail } from "@/lib/email/reader";
import { ingestInboundEmail } from "@/lib/inbound/ingest";
import { countDistinctFirms } from "@/lib/reports/firms";
import { WORD_REPORTS, seedWordReports } from "@/lib/demo/word-reports.mjs";
import { appJobHandlers } from "@/lib/jobs/registry";
import { addInternalUpvote } from "@/lib/triage/internal";
import { ASSESSMENT_JOB_KINDS, PROPOSE_GROUP_JOB, PROPOSE_TAGS_JOB } from "@/lib/jobs/kinds";
import { enqueueJob, runDueJobs, type JobHandlers } from "@/lib/jobs/runner";
import { saveRating, setComment } from "@/lib/reports/store";
import { getTriageCard } from "@/lib/triage/store";
import { findPersona } from "@/lib/access/persona";
import { actionSchema, applyStaffAction } from "@/lib/staff/actions";
import { createGroupHandlers } from "./handler";
import { createProposeGroupHandler } from "./propose-job";
import {
  approveGroup,
  getCardGrouping,
  getGroupCounts,
  getGroupReview,
  listApprovedGroups,
  listGroupsForModel,
  listStandAloneReports,
  placeReport,
  storeGroupProposal,
} from "./store";
import type { CardGrouping, GroupReview, ReviewGroup } from "./view";

let handle: DbHandle;
const made: string[] = [];
/** Every group title here carries this, so the groups can be found and removed. */
const marker = ` [${randomUUID().slice(0, 8)}]`;
const start = new Date("2026-12-20T10:00:00.000Z");
const attorneys = demoAttorneys({});
/** The seeded attorney at a firm, by firm name's place in the demo data. */
const attorneyAt = (index: number) => attorneys[index]?.id as string;

const handlers: JobHandlers = {
  [PROPOSE_GROUP_JOB]: createProposeGroupHandler(async () => fakeGrouper),
};

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => fakeGrouperControl.reset());

afterAll(async () => {
  fakeGrouperControl.reset();
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, `%${marker}%`));
  await handle.close();
});

async function rated(attorneyId?: string): Promise<Report> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId,
  });
  made.push(report.id);
  return report;
}

/**
 * A report with a written comment and one group job, due from `start`. The
 * jobs written with the rating and again with the comment are replaced by
 * that one, so each test here decides when AI is asked.
 */
async function newReport(comment: string, attorneyId?: string): Promise<Report> {
  const report = await rated(attorneyId);
  await setComment(handle.db, { reference: report.reference, comment, source: "written" });
  await handle.db.delete(jobs).where(eq(jobs.reportId, report.id));
  await enqueueJob(handle.db, { kind: PROPOSE_GROUP_JOB, reportId: report.id, now: start });
  return report;
}

/** Uses the Inbox, the way a request would: runs this report's due jobs. */
const useInbox = (report: Report, now = start) =>
  runDueJobs(handle.db, handlers, { now, reportId: report.id });

async function reviewed(title: string): Promise<ReviewGroup | undefined> {
  return (await getGroupReview(handle.db)).groups.find((group) => group.title === title + marker);
}

describe("a report's group proposal (real Postgres, AI fake: not evidence of classification)", () => {
  it("is written as a job with the report, and proposes a new group that nothing has joined", async () => {
    const bare = await rated();
    const written = await handle.db.select().from(jobs).where(eq(jobs.reportId, bare.id));
    expect(written.filter((job) => job.kind === PROPOSE_GROUP_JOB)).toMatchObject([
      { state: "pending", attempts: 0 },
    ]);

    const report = await newReport("Every heading has the Normal style.", attorneyAt(1));

    fakeGrouperControl.setScript([
      { group: `Lost headings${marker}`, reason: "The comment says headings lost their style." },
    ]);
    expect(await useInbox(report)).toEqual({ ran: 1 });

    const group = await reviewed("Lost headings");
    expect(group).toMatchObject({
      status: "proposed",
      rehearsal: false,
      counts: { reports: 0, firms: 0, monthlyRecurringRevenueCents: 0 },
    });
    expect(group?.rows).toEqual([
      {
        reference: report.reference,
        customerName: "Owen Bell",
        firmId: attorneys[1]?.firmId,
        firmName: "Bell & Reed",
        rating: "not_good",
        comment: "Every heading has the Normal style.",
        state: "proposed",
        reason: "The comment says headings lost their style.",
        duplicateOf: null,
      },
    ]);
  });
});

const headings = `Word headings lost${marker}`;
const blocked = `Word download blocked${marker}`;
/** How the fake sorts the Word reports. Scripted: it proves nothing about the real model. */
const wordRules = [
  {
    commentIncludes: ["heading", "outline", "section titles", "navigation pane"],
    step: { group: headings, duplicateOfSameFirm: true },
  },
  { commentIncludes: ["never get the file", "download never starts"], step: { group: blocked } },
];

const group = async (title: string) =>
  (await getGroupReview(handle.db)).groups.find((candidate) => candidate.title === title);

describe("the eleven raw Word reports through the real job path (real Postgres, AI fake: counting and linking only, not evidence of classification)", () => {
  const references = WORD_REPORTS.map((report) => report.reference);
  let seeded: Report[] = [];

  beforeAll(async () => {
    await handle.db.delete(reports).where(like(reports.reference, "ESQ-W0RD%"));
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      expect(await seedWordReports(client, {})).toEqual({ inserted: 11 });
      // Seeding again adds no report and no job.
      expect(await seedWordReports(client, {})).toEqual({ inserted: 0 });
    } finally {
      await client.end();
    }
    seeded = await handle.db
      .select()
      .from(reports)
      .where(inArray(reports.reference, references))
      .orderBy(reports.createdAt);
    made.push(...seeded.map((report) => report.id));
  });

  it("are seeded raw: attributed, with the jobs a submitted report gets, in no group and with no proposal", async () => {
    expect(seeded.map((report) => report.reference)).toEqual(references);
    expect(new Set(seeded.map((report) => report.firmId)).size).toBe(10);
    const written = await handle.db
      .select({ kind: jobs.kind, state: jobs.state })
      .from(jobs)
      .where(inArray(jobs.reportId, seeded.map((report) => report.id)));
    // The seed writes exactly the assessment jobs, of kinds the app's own
    // registry runs, and no receipt.
    const kinds = Object.keys(appJobHandlers({}));
    expect(written).toHaveLength(22);
    expect(written.every((job) => job.state === "pending" && kinds.includes(job.kind))).toBe(true);
    expect([...new Set(written.map((job) => job.kind))].sort()).toEqual([...ASSESSMENT_JOB_KINDS].sort());
    expect(written.filter((job) => job.kind === PROPOSE_GROUP_JOB)).toHaveLength(11);

    const review = await getGroupReview(handle.db);
    const listed = [...review.groups.flatMap((g) => g.rows), ...review.standAlone];
    expect(listed.filter((row) => references.includes(row.reference))).toEqual([]);
  });

  it("propose two groups, nine reports from eight firms and two from two, joining nothing until a triager approves", async () => {
    // The missed-files report arrives among them and belongs to neither group.
    const missedFiles = await newReport(
      "I didn\u2019t realize two files were skipped until I checked the results myself.",
      attorneyAt(0),
    );
    fakeGrouperControl.setScript([], { rules: wordRules });
    for (const report of [...seeded.slice(0, 5), missedFiles, ...seeded.slice(5)]) {
      await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
      expect(await useInbox(report)).toEqual({ ran: 1 });
    }

    const lost = (await group(headings)) as ReviewGroup;
    const stuck = (await group(blocked)) as ReviewGroup;
    expect(lost.status).toBe("proposed");
    expect(lost.rows.map((row) => row.reference)).toEqual(references.slice(0, 9));
    expect(stuck.rows.map((row) => row.reference)).toEqual(references.slice(9));
    expect(lost.rows.every((row) => row.state === "proposed")).toBe(true);
    // Proposed is not joined: the groups count nothing yet.
    expect(lost.counts).toEqual({ reports: 0, firms: 0, monthlyRecurringRevenueCents: 0 });
    expect(await getGroupCounts(handle.db, lost.id)).toEqual(lost.counts);
    expect((await listApprovedGroups(handle.db)).map((g) => g.id)).not.toContain(lost.id);

    // Bell & Reed's second report is flagged as a likely duplicate of its first.
    expect(lost.rows[1]?.duplicateOf).toEqual({
      reference: references[0],
      reason: "Fake grouper: scripted likely duplicate.",
    });
    expect(lost.rows.filter((row) => row.duplicateOf !== null)).toHaveLength(1);

    // The missed-files report is in neither Word group; AI proposes it stand alone.
    const everyRow = [...lost.rows, ...stuck.rows].map((row) => row.reference);
    expect(everyRow).not.toContain(missedFiles.reference);
    const alone = (await getGroupReview(handle.db)).standAlone;
    expect(alone.find((row) => row.reference === missedFiles.reference)).toMatchObject({
      state: "proposed",
      firmName: "Northline Legal",
    });
    expect(await listStandAloneReports(handle.db)).not.toContainEqual(
      expect.objectContaining({ reference: missedFiles.reference }),
    );
  });

  it("holds back the report a triager excludes and counts the rest by distinct firm and revenue", async () => {
    const lost = (await group(headings)) as ReviewGroup;
    // Hold back Hale Law's report: eight reports from seven firms remain.
    const heldBack = references[2] as string;
    expect(
      await approveGroup(handle.db, { groupId: lost.id, excluded: [heldBack], personaId: "triager" }),
    ).toEqual({ status: "ok" });

    const approved = (await group(headings)) as ReviewGroup;
    expect(approved.status).toBe("approved");
    expect(approved.counts).toEqual({ reports: 8, firms: 7, monthlyRecurringRevenueCents: 350_000 });
    // Every original is still listed under the group, the excluded one as held.
    expect(approved.rows.map((row) => [row.reference, row.state])).toEqual(
      references.slice(0, 9).map((reference) => [reference, reference === heldBack ? "held" : "member"]),
    );
    // Each row is a real report whose triage card opens.
    for (const row of approved.rows) {
      expect(await getTriageCard(handle.db, row.reference)).toMatchObject({ reference: row.reference });
    }
    expect((await getCardGrouping(handle.db, heldBack))?.placement).toBeNull();
    expect((await getCardGrouping(handle.db, heldBack))?.proposal).toMatchObject({
      state: "held",
      group: { title: headings, status: "approved" },
    });
    expect((await getCardGrouping(handle.db, references[0] as string))?.placement).toEqual({
      group: { id: lost.id, title: headings },
      origin: "proposal",
      decidedBy: "Tomas Reyes",
    });

    // A later AI run for the held report, or for one already in the group, changes nothing.
    fakeGrouperControl.setScript([], { fallback: { group: blocked } });
    for (const report of [seeded[2], seeded[0]] as Report[]) {
      await enqueueJob(handle.db, { kind: PROPOSE_GROUP_JOB, reportId: report.id, now: start });
      await useInbox(report);
    }
    expect((await group(headings))?.rows).toEqual(approved.rows);
    expect((await group(blocked))?.rows.map((row) => row.reference)).toEqual(references.slice(9));
  });

  it("takes the held report in when the triager approves again without excluding it", async () => {
    const lost = (await group(headings)) as ReviewGroup;
    await approveGroup(handle.db, { groupId: lost.id, excluded: [], personaId: "product_owner" });
    const stuck = (await group(blocked)) as ReviewGroup;
    await approveGroup(handle.db, { groupId: stuck.id, excluded: [], personaId: "triager" });

    // The seeded numbers the Reach and Revenue orderings rest on.
    expect(await getGroupCounts(handle.db, lost.id)).toEqual({
      reports: 9,
      firms: 8,
      monthlyRecurringRevenueCents: 400_000,
    });
    expect(await getGroupCounts(handle.db, stuck.id)).toEqual({
      reports: 2,
      firms: 2,
      monthlyRecurringRevenueCents: 3_000_000,
    });
    const listed = (await listApprovedGroups(handle.db)).filter((g) => g.title.endsWith(marker));
    expect(listed).toEqual([
      {
        id: lost.id,
        title: headings,
        rehearsal: false,
        references: references.slice(0, 9),
        counts: { reports: 9, firms: 8, monthlyRecurringRevenueCents: 400_000 },
      },
      {
        id: stuck.id,
        title: blocked,
        rehearsal: false,
        references: references.slice(9),
        counts: { reports: 2, firms: 2, monthlyRecurringRevenueCents: 3_000_000 },
      },
    ]);
  });

  it("leaves every count as it was when staff add internal upvotes", async () => {
    const lost = (await group(headings)) as ReviewGroup;
    const before = await getGroupCounts(handle.db, lost.id);
    for (const personaId of ["triager", "product_owner"] as const) {
      await addInternalUpvote(handle.db, { reference: references[0] as string, personaId });
    }
    expect(await getGroupCounts(handle.db, lost.id)).toEqual(before);
    expect((await group(headings))?.counts).toEqual(before);
  });
});

describe("staff grouping decisions", () => {
  it("keeps explicit exclusions for later review across approvals and AI reassessment", async () => {
    const db = handle.db;
    const title = `Hold for review${marker}`;
    const actor = findPersona("triager")!;
    const [first, second, held, pending] = await Promise.all([
      newReport("First"), newReport("Second"), newReport("Hold"), newReport("Pending"),
    ]);
    fakeGrouperControl.setScript([], { fallback: { group: title } });
    for (const report of [first, second, held, pending]) await useInbox(report);
    const groupId = (await group(title))!.id;
    await applyStaffAction(db, actor, actionSchema.parse({
      type: "group", groupId, title, references: [first.reference, second.reference],
      excluded: [{ reference: held.reference, groupId }],
    }));
    const state = async (report: Report) => (await getCardGrouping(db, report.reference))?.proposal?.state;
    expect(await state(held)).toBe("held");
    expect(await state(pending)).toBe("proposed");

    const later = await newReport("Later");
    await useInbox(later);
    await applyStaffAction(db, actor, actionSchema.parse({
      type: "assign", assignments: [{ reference: pending.reference, groupId }],
      excluded: [{ reference: later.reference, groupId }],
    }));
    fakeGrouperControl.reset();
    for (const report of [held, later]) {
      await enqueueJob(db, { kind: PROPOSE_GROUP_JOB, reportId: report.id, now: start });
      await useInbox(report);
      expect(await state(report)).toBe("held");
    }
    expect((await group(title))?.counts.reports).toBe(3);
  });
});

describe("counting firms (real Postgres, AI fake: not evidence of classification)", () => {
  it("counts a firm once for a follow-up and its original, and no firm for an unknown sender", async () => {
    const title = `Counting${marker}`;
    fakeGrouperControl.setScript([], { fallback: { group: title } });
    // An original and a second report from the same firm, as a follow-up is,
    // and a report attributed to nobody, as an unknown sender's is.
    const original = await newReport("The export lost my headings.", attorneyAt(10));
    const followUp = await newReport("Following up: still no headings.", attorneyAt(10));
    const unknown = await newReport("Headings are gone here too.");
    for (const report of [original, followUp, unknown]) await useInbox(report);
    const proposed = (await group(title)) as ReviewGroup;
    expect(proposed.rows.find((row) => row.reference === unknown.reference)).toMatchObject({
      firmId: null,
      firmName: null,
      customerName: null,
    });

    await approveGroup(handle.db, { groupId: proposed.id, excluded: [], personaId: "triager" });

    // Three reports, one firm (Greybridge, $18,000 a month), counted once.
    expect(await getGroupCounts(handle.db, proposed.id)).toEqual({
      reports: 3,
      firms: 1,
      monthlyRecurringRevenueCents: 1_800_000,
    });
  });

  it("proposes a group for an emailed report, and counts an original, its emailed follow-up and an unknown sender as three reports from one firm", async () => {
    const title = `Emailed${marker}`;
    const inbound = "feedback@in-stride.example";
    fakeGrouperControl.setScript([], { fallback: { group: title } });
    // Owen Bell of Bell & Reed (lib/demo/data.mjs) rates in Esquire, then
    // writes in citing the reference; a stranger writes in about the same thing.
    const original = await newReport("The export lost my headings.", attorneyAt(1));
    const email = (over: Partial<ReceivedEmail>): ReceivedEmail => ({
      emailId: randomUUID(),
      from: "Owen Bell <owen.bell@bell-reed.example>",
      to: [inbound],
      receivedFor: [inbound],
      subject: "Headings",
      text: "Every heading is plain text.",
      html: null,
      ...over,
    });
    const emailed: Report[] = [];
    for (const message of [
      email({ subject: `Re: ${original.reference} still happening` }),
      email({ from: "stranger@unknown-firm.example" }),
    ]) {
      fakeEmailReaderControl.receive(message);
      const result = await ingestInboundEmail(handle.db, {
        reader: fakeEmailReader,
        inboundAddress: inbound,
        emailId: message.emailId,
      });
      if (result.status !== "created") throw new Error(`The email was not ingested: ${result.status}`);
      made.push(result.report.id);
      emailed.push(result.report);
    }
    fakeEmailReaderControl.reset();
    const [followUp, unknown] = emailed as [Report, Report];
    expect(followUp).toMatchObject({ source: "email", rating: null, followUpOf: original.id });
    expect(unknown).toMatchObject({ source: "email", rating: null, unknownSender: true, firmId: null });

    // The emailed reports were given their group job like any other report.
    await useInbox(original);
    const later = new Date(Date.now() + 60_000);
    for (const report of emailed) expect(await useInbox(report, later)).toEqual({ ran: 1 });

    const proposed = (await group(title)) as ReviewGroup;
    expect(proposed.rows.map((row) => [row.reference, row.state, row.rating, row.firmName])).toEqual([
      [original.reference, "proposed", "not_good", "Bell & Reed"],
      [followUp.reference, "proposed", null, "Bell & Reed"],
      [unknown.reference, "proposed", null, null],
    ]);

    await approveGroup(handle.db, { groupId: proposed.id, excluded: [], personaId: "triager" });

    const ids = [original.id, followUp.id, unknown.id];
    expect(await countDistinctFirms(handle.db, ids)).toBe(1);
    expect(await getGroupCounts(handle.db, proposed.id)).toMatchObject({ reports: 3, firms: 1 });
    expect((await group(title))?.counts).toMatchObject({ reports: 3, firms: 1 });
    expect(
      (await listApprovedGroups(handle.db)).find((approved) => approved.id === proposed.id)?.counts,
    ).toMatchObject({ reports: 3, firms: 1 });
  });

  it("answers null for a group that does not exist", async () => {
    expect(await getGroupCounts(handle.db, randomUUID())).toBeNull();
    expect(await getGroupCounts(handle.db, "not-a-group")).toBeNull();
    expect(
      await approveGroup(handle.db, { groupId: randomUUID(), excluded: [], personaId: "triager" }),
    ).toEqual({ status: "not_found" });
  });
});

describe("standing alone and grouping by hand (real Postgres, AI fake: not evidence of classification)", () => {
  it("lets a report stand alone only once a staff member says so", async () => {
    const report = await newReport("Unlike anything else we have heard.", attorneyAt(4));
    await useInbox(report);
    expect((await getCardGrouping(handle.db, report.reference))?.proposal).toEqual({
      group: null,
      reason: "Fake grouper: scripted stand alone.",
      state: "proposed",
      duplicateOf: null,
    });
    expect((await listStandAloneReports(handle.db)).map((r) => r.reference)).not.toContain(report.reference);

    expect(
      await placeReport(handle.db, {
        reference: report.reference,
        placement: { kind: "stand_alone" },
        personaId: "triager",
      }),
    ).toEqual({ status: "ok" });

    expect(await getCardGrouping(handle.db, report.reference)).toMatchObject({
      placement: { group: null, origin: "proposal", decidedBy: "Tomas Reyes" },
      proposal: null,
    });
    expect(await listStandAloneReports(handle.db)).toContainEqual({
      reference: report.reference,
      counts: { reports: 1, firms: 1, monthlyRecurringRevenueCents: 50_000 },
    });
    const alone = (await getGroupReview(handle.db)).standAlone;
    expect(alone.find((row) => row.reference === report.reference)?.state).toBe("member");
  });

  it.each([
    ["pending", {}],
    ["retrying", { fail: true }],
    ["failed", { fail: true }],
  ] as const)("groups a report by hand while its job is %s, and a later AI answer does not move it", async (state, step) => {
    const title = `By hand ${state}${marker}`;
    const report = await newReport("Grouped by a person.", attorneyAt(5));
    fakeGrouperControl.setScript([], { fallback: step });
    if (state === "retrying") await useInbox(report);
    if (state === "failed") {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await useInbox(report, new Date(start.getTime() + attempt * 3_600_000));
      }
    }
    expect((await getCardGrouping(handle.db, report.reference))?.job?.state).toBe(state);

    expect(
      await placeReport(handle.db, {
        reference: report.reference,
        placement: { kind: "new_group", title },
        personaId: "product_owner",
      }),
    ).toEqual({ status: "ok" });
    const byHand = (await group(title)) as ReviewGroup;
    expect(byHand).toMatchObject({
      status: "approved",
      counts: { reports: 1, firms: 1, monthlyRecurringRevenueCents: 50_000 },
    });
    expect(byHand.rows).toMatchObject([{ reference: report.reference, state: "member", reason: null }]);

    // AI answers afterwards with something else: the person's decision stands.
    fakeGrouperControl.setScript([], { fallback: { group: `Elsewhere ${state}${marker}` } });
    await enqueueJob(handle.db, { kind: PROPOSE_GROUP_JOB, reportId: report.id, now: start });
    await useInbox(report, new Date(start.getTime() + 86_400_000));
    expect((await getCardGrouping(handle.db, report.reference))?.placement?.group?.title).toBe(title);
    expect(await group(`Elsewhere ${state}${marker}`)).toBeUndefined();
  });

  it("moves a report to another group by hand, dismissing AI's proposal and dropping the group it leaves empty", async () => {
    const proposedTitle = `Proposed only${marker}`;
    const report = await newReport("Wrongly grouped by AI.", attorneyAt(6));
    const other = await newReport("The group it really belongs to.", attorneyAt(7));
    await placeReport(handle.db, {
      reference: other.reference,
      placement: { kind: "new_group", title: `Right group${marker}` },
      personaId: "triager",
    });
    const right = (await group(`Right group${marker}`)) as ReviewGroup;
    fakeGrouperControl.setScript([{ group: proposedTitle }]);
    await useInbox(report);
    expect(await group(proposedTitle)).toBeDefined();

    expect(
      await placeReport(handle.db, {
        reference: report.reference,
        placement: { kind: "group", groupId: right.id },
        personaId: "triager",
      }),
    ).toEqual({ status: "ok" });

    expect(await getGroupCounts(handle.db, right.id)).toMatchObject({ reports: 2, firms: 2 });
    expect(await getCardGrouping(handle.db, report.reference)).toMatchObject({
      placement: { group: { id: right.id }, origin: "manual" },
      proposal: null,
    });
    expect(await group(proposedTitle)).toBeUndefined();
    expect(
      await handle.db.select().from(feedbackGroups).where(eq(feedbackGroups.title, proposedTitle)),
    ).toEqual([]);
  });

  it("refuses an unknown report, an unknown group and an empty title", async () => {
    const report = await newReport("Nowhere to go.");
    const place = (reference: string, placement: Parameters<typeof placeReport>[1]["placement"]) =>
      placeReport(handle.db, { reference, placement, personaId: "triager" });
    expect(await place("ESQ-00000000", { kind: "stand_alone" })).toEqual({ status: "not_found" });
    expect(await place(report.reference, { kind: "group", groupId: randomUUID() })).toEqual({
      status: "unknown_group",
    });
    expect(await place(report.reference, { kind: "new_group", title: "   " })).toEqual({
      status: "invalid_title",
    });
    expect(await getCardGrouping(handle.db, "ESQ-00000000")).toBeNull();
    expect((await getCardGrouping(handle.db, report.reference))?.placement).toBeNull();
  });
});

describe("storing a group proposal (real Postgres, AI fake: not evidence of classification)", () => {
  it("shows the model the report's evidence and the groups with their reports, but not the report itself", async () => {
    const title = `Shown to the model${marker}`;
    const first = await newReport("The first of its kind.", attorneyAt(8));
    fakeGrouperControl.setScript([{ group: title }]);
    await useInbox(first);
    const second = await newReport("Much the same as the first.", attorneyAt(9));
    const shown: GrouperInput[] = [];
    const recording: Grouper = {
      async proposeGroup(input) {
        shown.push(input);
        return { placement: { kind: "stand_alone" }, reason: "Recorded.", duplicateOf: null };
      },
    };
    await runDueJobs(
      handle.db,
      { [PROPOSE_GROUP_JOB]: createProposeGroupHandler(async () => recording) },
      { now: start, reportId: second.id },
    );

    expect(shown).toHaveLength(1);
    expect(shown[0]?.report).toEqual({
      reference: second.reference,
      source: "form",
      firmName: "Barton Law",
      rating: "not_good",
      emailSubject: null,
      comment: "Much the same as the first.",
      commentAuthorship: "written",
      excerpt: [],
    });
    const listed = shown[0]?.groups.find((g) => g.title === title);
    expect(listed).toMatchObject({
      approved: false,
      reports: [
        { reference: first.reference, firmName: "Pike & Co", rating: "not_good", comment: "The first of its kind." },
      ],
    });
    expect(shown[0]?.groups.flatMap((g) => g.reports.map((r) => r.reference))).not.toContain(second.reference);
  });

  it("includes subject-only emails in tagging, grouping, and later model comparisons", async () => {
    const inboundAddress = "feedback@in-stride.example";
    const emailId = randomUUID();
    const subject = "Cannot open a filing due in ten minutes";
    fakeEmailReaderControl.receive({
      emailId, from: "sender@example.com", to: [inboundAddress], receivedFor: [inboundAddress],
      subject, text: "", html: null,
    });
    const result = await ingestInboundEmail(handle.db, {
      reader: fakeEmailReader, inboundAddress, emailId, now: start,
    });
    if (result.status !== "created") throw new Error(result.status);
    made.push(result.report.id);
    const grouping: string[] = [];
    const tagging: string[] = [];
    const record: JobHandlers = {
      [PROPOSE_TAGS_JOB]: createProposeTagsHandler(async () => ({
        async proposeTags(input) {
          tagging.push(buildTaggerInput(input));
          return { tags: [] };
        },
      })),
      [PROPOSE_GROUP_JOB]: createProposeGroupHandler(async () => ({
        async proposeGroup(input) {
          grouping.push(buildGrouperInput(input));
          return { placement: { kind: "new", title: `Filing blocked${marker}` }, reason: "Cannot open.", duplicateOf: null };
        },
      })),
    };
    const next = await newReport("I cannot open my filing.");
    for (const report of [result.report, next]) {
      await runDueJobs(handle.db, record, { now: start, reportId: report.id });
    }
    expect(tagging[0]).toContain(subject);
    expect(grouping[0]).toContain(subject);
    expect(grouping[1]).toContain(subject);
  });

  it("keeps archived groups and reports out of model comparisons and new proposals", async () => {
    const db = handle.db;
    const actor = findPersona("triager")!;
    const title = `Archived work${marker}`;
    const [first, second, extra, active, archived, next] = await Promise.all([
      newReport("First"), newReport("Second"), newReport("Open suggestion"),
      newReport("Active"), newReport("Archived"), newReport("Next"),
    ]);
    const references = [first.reference, second.reference];
    await applyStaffAction(db, actor, { type: "group", title, references });
    const groupId = (await group(title))!.id;
    const live = `Live work${marker}`;
    fakeGrouperControl.setScript([{ group: title }, { group: live }, { group: live }, { group: title }]);
    for (const report of [extra, active, archived]) await useInbox(report);
    await applyStaffAction(db, actor, { type: "archive", references, archived: true });
    await applyStaffAction(db, actor, { type: "archive", references: [archived.reference], archived: true });
    const shown = await listGroupsForModel(db, next.id);
    expect(shown.find((g) => g.id === groupId)).toBeUndefined();
    expect(shown.find((g) => g.title === live)?.reports.map((r) => r.reference)).toEqual([active.reference]);

    await useInbox(next);
    const proposal = (await getCardGrouping(db, next.reference))?.proposal;
    expect(proposal?.group).toMatchObject({ status: "proposed" });
    expect(proposal?.group?.id).not.toBe(groupId);
    expect((await group(title))?.counts.reports).toBe(2);
  });

  it("rejects a group or duplicate that was archived while the model was running", async () => {
    const db = handle.db;
    const actor = findPersona("triager")!;
    const title = `Archived in flight${marker}`;
    const [a, b, next] = await Promise.all([newReport("First"), newReport("Second"), newReport("Next")]);
    const references = [a.reference, b.reference];
    await applyStaffAction(db, actor, { type: "group", title, references });
    const groupId = (await group(title))!.id;
    const [job] = await db.select().from(jobs).where(eq(jobs.reportId, next.id));
    await applyStaffAction(db, actor, { type: "archive", references, archived: true });
    const store = (placement: Parameters<typeof storeGroupProposal>[1]["result"]["placement"]) =>
      storeGroupProposal(db, {
        reportId: next.id, jobId: job!.id, evidenceVersion: 2,
        result: { placement, reason: "Related.", duplicateOf: { reference: a.reference, reason: "Same issue." } },
      });
    await expect(store({ kind: "existing", groupId })).rejects.toThrow();
    await store({ kind: "stand_alone" });
    expect((await getCardGrouping(db, next.reference))?.proposal?.duplicateOf).toBeNull();
  });

  it("replaces an undecided proposal, records the evidence version the job read, and drops the proposed group left empty", async () => {
    const report = await newReport("AI changes its mind about this one.", attorneyAt(3));
    fakeGrouperControl.setScript([{ group: `First thought${marker}` }, { group: `Second thought${marker}` }]);
    await useInbox(report);
    expect(await group(`First thought${marker}`)).toBeDefined();

    await enqueueJob(handle.db, { kind: PROPOSE_GROUP_JOB, reportId: report.id, now: start });
    await useInbox(report);

    expect(await group(`First thought${marker}`)).toBeUndefined();
    expect((await group(`Second thought${marker}`))?.rows.map((row) => row.reference)).toEqual([
      report.reference,
    ]);
    const stored = await handle.db
      .select({ evidenceVersion: groupProposals.evidenceVersion, status: groupProposals.status })
      .from(groupProposals)
      .where(eq(groupProposals.reportId, report.id));
    // The rating made version 1 and the comment version 2.
    expect(stored).toEqual([{ evidenceVersion: 2, status: "proposed" }]);
    const ran = await handle.db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(eq(jobs.reportId, report.id));
    expect(ran.map((job) => job.payload)).toEqual([
      { evidenceVersion: 2, discarded: false },
      { evidenceVersion: 2, discarded: false },
    ]);
    expect(
      await handle.db.select().from(reportGroupings).where(eq(reportGroupings.reportId, report.id)),
    ).toEqual([]);
  });

  it("fails the attempt when the model names a group that does not exist, and ignores a duplicate it cannot find", async () => {
    const report = await newReport("The model answers oddly.");
    const [job] = await handle.db.select().from(jobs).where(eq(jobs.reportId, report.id));
    const store = (result: Parameters<typeof storeGroupProposal>[1]["result"]) =>
      storeGroupProposal(handle.db, {
        reportId: report.id,
        jobId: job?.id as string,
        evidenceVersion: null,
        result,
      });
    await expect(
      store({ placement: { kind: "existing", groupId: randomUUID() }, reason: "x", duplicateOf: null }),
    ).rejects.toThrow("does not exist");

    expect(
      await store({
        placement: { kind: "stand_alone" },
        reason: "  ",
        duplicateOf: { reference: report.reference, reason: "Itself." },
      }),
    ).toEqual({ stored: true });
    expect((await getCardGrouping(handle.db, report.reference))?.proposal).toEqual({
      group: null,
      reason: "No reason was given.",
      state: "proposed",
      duplicateOf: null,
    });
  });
});

describe("feedback group routes (real Postgres, AI fake: not evidence of classification)", () => {
  let started = 0;
  const routesAs = (personaId: "triager" | "product_owner") =>
    createGroupHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona(personaId) }),
      getDb: () => handle.db,
      startDueJobs: () => {
        started += 1;
      },
    });
  const post = (body: unknown) =>
    new Request("http://localhost/api/inbox/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const get = () => new Request("http://localhost/api/inbox/groups");
  const on = (report: Report) => ({ params: Promise.resolve({ reference: report.reference }) });

  it("lets a triager review a group, hold one report back and approve the rest, as themselves", async () => {
    const title = `Through the routes${marker}`;
    fakeGrouperControl.setScript([], { fallback: { group: title } });
    const kept = await newReport("Kept in the group.", attorneyAt(1));
    const another = await newReport("Another from the same firm.", attorneyAt(1));
    const held = await newReport("Held back from it.", attorneyAt(4));
    for (const report of [kept, another, held]) await useInbox(report);
    const routes = routesAs("triager");
    started = 0;

    const before = (await (await routes.getReview(get())).json()) as { review: GroupReview };
    const proposed = before.review.groups.find((g) => g.title === title) as ReviewGroup;
    expect(proposed.rows.map((row) => row.state)).toEqual(["proposed", "proposed", "proposed"]);

    await applyStaffAction(handle.db, findPersona("triager")!, {
      type: "group",
      groupId: proposed.id,
      title,
      references: [kept.reference, another.reference],
    });
    const after = ((await (await routes.getReview(get())).json()) as { review: GroupReview }).review.groups.find(
      (g) => g.id === proposed.id,
    );
    expect(after).toMatchObject({
      status: "approved",
      counts: { reports: 2, firms: 1, monthlyRecurringRevenueCents: 50_000 },
    });
    expect(after?.rows.map((row) => [row.reference, row.state])).toEqual([
      [kept.reference, "member"],
      [another.reference, "member"],
      [held.reference, "proposed"],
    ]);
    const grouping = (await (await routes.getGrouping(get(), on(kept))).json()) as {
      grouping: CardGrouping;
    };
    expect(grouping.grouping.placement).toMatchObject({ decidedBy: "Tomas Reyes", origin: "proposal" });
    // Each answered request is a use of the Inbox.
    expect(started).toBe(3);
  });

  it("shows the product owner's manual grouping and split on the report", async () => {
    const report = await newReport("Placed through the route.", attorneyAt(2));
    const other = await newReport("Second report.", attorneyAt(4));
    const routes = routesAs("product_owner");
    const owner = findPersona("product_owner")!;
    const title = `Manual grouping${marker}`;
    await applyStaffAction(handle.db, owner, {
      type: "group",
      references: [report.reference, other.reference],
      title,
    });
    const read = async () => ((await (await routes.getGrouping(get(), on(report))).json()) as {
      grouping: CardGrouping;
    }).grouping.placement;
    expect(await read()).toMatchObject({ group: { title }, origin: "manual", decidedBy: "Ingrid Solberg" });
    await applyStaffAction(handle.db, owner, { type: "split", reference: report.reference });
    expect(await read()).toEqual({ group: null, origin: "manual", decidedBy: "Ingrid Solberg" });

    // The job has not failed, so there is nothing to retry.
    expect((await routes.retryJob(post({}), on(report))).status).toBe(409);
  });

  it("retries a failed group proposal job from the report", async () => {
    const report = await newReport("Its job failed.", attorneyAt(2));
    fakeGrouperControl.setScript([], { fallback: { fail: true } });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await useInbox(report, new Date(start.getTime() + attempt * 3_600_000));
    }
    const response = await routesAs("triager").retryJob(post({}), on(report));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { grouping: CardGrouping }).grouping.job).toMatchObject({
      state: "pending",
      attempts: 0,
    });
  });
});

describe("a late comment and group proposals (real Postgres, AI fake: not evidence of classification)", () => {
  const until = async (ready: () => boolean) => {
    for (let waited = 0; !ready(); waited += 1) {
      if (waited > 400) throw new Error("Timed out waiting.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  it("discards the answer AI gave before the comment arrived, and keeps the reassessment's", async () => {
    const report = await rated(attorneyAt(6));
    await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
    fakeGrouperControl.setScript([
      { hold: true, group: `From the rating alone${marker}` },
      { group: `From the comment${marker}` },
    ]);
    const running = useInbox(report);
    await until(() => fakeGrouperControl.holding() === 1);

    // The comment arrives while AI is still answering about the rating alone.
    await setComment(handle.db, {
      reference: report.reference,
      comment: "The download never arrives.",
      source: "written",
    });
    fakeGrouperControl.release();
    await running;

    // The stale answer left no proposal and no group behind.
    expect(await group(`From the rating alone${marker}`)).toBeUndefined();
    expect(
      await handle.db
        .select()
        .from(feedbackGroups)
        .where(eq(feedbackGroups.title, `From the rating alone${marker}`)),
    ).toEqual([]);
    expect((await getCardGrouping(handle.db, report.reference))?.proposal).toBeNull();

    // The reassessment written with the comment runs on the current evidence.
    await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
    await useInbox(report);
    expect((await group(`From the comment${marker}`))?.rows).toMatchObject([
      { reference: report.reference, state: "proposed", comment: "The download never arrives." },
    ]);
    const ran = await handle.db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(and(eq(jobs.reportId, report.id), eq(jobs.kind, PROPOSE_GROUP_JOB)))
      .orderBy(jobs.createdAt);
    expect(ran.map((job) => job.payload)).toEqual([
      { evidenceVersion: 1, discarded: true },
      { evidenceVersion: 2, discarded: false },
    ]);
  });

  it("withdraws a rating-only proposal through a failed reassessment and reuses its title on retry", async () => {
    const report = await rated(attorneyAt(6));
    const title = `Same title after retry${marker}`;
    fakeGrouperControl.setScript([
      { group: title, reason: "Rating only" },
      { fail: true },
      { group: title, reason: "Based on the comment" },
    ]);
    const run = async () => {
      await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
      expect(await useInbox(report)).toEqual({ ran: 1 });
    };
    await run();
    expect((await group(title))?.rows[0]?.reason).toBe("Rating only");

    await setComment(handle.db, {
      reference: report.reference, comment: "My headings disappeared.", source: "written",
    });
    expect((await getCardGrouping(handle.db, report.reference))?.proposal).toBeNull();
    await run();
    expect(await group(title)).toBeUndefined();
    expect(await getCardGrouping(handle.db, report.reference)).toMatchObject({
      proposal: null, job: { state: "retrying" },
    });
    await run();
    expect((await group(title))?.rows).toMatchObject([
      { reference: report.reference, reason: "Based on the comment" },
    ]);
  });

  it("leaves approved membership and a held-back report as they were when a late comment reassesses them", async () => {
    const title = `Settled before the comment${marker}`;
    const joined = await rated(attorneyAt(7));
    const held = await rated(attorneyAt(8));
    fakeGrouperControl.setScript([
      { group: title },
      { group: title, duplicateOf: joined.reference, reason: "The ratings match." },
    ]);
    for (const report of [joined, held]) {
      await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
      await useInbox(report);
    }
    const proposed = (await group(title)) as ReviewGroup;
    await approveGroup(handle.db, {
      groupId: proposed.id,
      excluded: [held.reference],
      personaId: "triager",
    });
    const settled = (await group(title)) as ReviewGroup;
    expect(settled.rows.map((row) => row.state)).toEqual(["member", "held"]);
    expect(settled.rows[1]?.duplicateOf?.reference).toBe(joined.reference);

    // Both attorneys comment late; AI now thinks both belong somewhere else.
    fakeGrouperControl.setScript([], { fallback: { group: `Somewhere else${marker}` } });
    for (const report of [joined, held]) {
      await setComment(handle.db, {
        reference: report.reference,
        comment: "A late comment.",
        source: "written",
      });
      await handle.db.update(jobs).set({ runAt: start }).where(eq(jobs.reportId, report.id));
      expect(await useInbox(report)).toEqual({ ran: 1 });
    }

    const after = (await group(title)) as ReviewGroup;
    expect(after.rows.map((row) => [row.reference, row.state])).toEqual([
      [joined.reference, "member"],
      [held.reference, "held"],
    ]);
    expect(after.rows.map((row) => row.comment)).toEqual(["A late comment.", "A late comment."]);
    expect(after.counts).toEqual(settled.counts);
    expect(await group(`Somewhere else${marker}`)).toBeUndefined();
    expect(after.rows[1]?.duplicateOf).toBeNull();
    expect(after.rows[1]?.reason).not.toContain("The ratings match.");
    await applyStaffAction(handle.db, findPersona("triager")!, {
      type: "assign", assignments: [{ reference: held.reference, groupId: proposed.id }],
    });
    expect((await group(title))?.rows.map((row) => row.state)).toEqual(["member", "member"]);
  });
});
