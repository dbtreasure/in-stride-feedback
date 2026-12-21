// Every report is on the board, once: against the real local Postgres with
// the demo data seeded, the eleven Word reports seeded raw, and the
// controllable fake for the grouping model. A report is a card of its own from
// the moment it arrives; approving a group collapses its members into one
// card. The fake answers as scripted, so this is evidence of what the board
// holds and counts at each stage of approval, not of how the real model
// groups a report.
// Removes only the reports and groups it made.
import { randomUUID } from "node:crypto";
import { eq, inArray, isNull, like, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeGrouper, fakeGrouperControl } from "@/lib/ai/fake-grouper";
import { connect, type DbHandle } from "@/lib/db/client";
import { feedbackGroups, jobs, reports, workItemPlacements, type Report } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { WORD_REPORTS, seedWordReports } from "@/lib/demo/word-reports.mjs";
import { fakeEmailReader, fakeEmailReaderControl } from "@/lib/email/fake-reader";
import type { ReceivedEmail } from "@/lib/email/reader";
import { createProposeGroupHandler } from "@/lib/groups/propose-job";
import { approveGroup, getGroupReview, placeReport } from "@/lib/groups/store";
import type { GroupReview, ReviewGroup } from "@/lib/groups/view";
import { ingestInboundEmail } from "@/lib/inbound/ingest";
import { PROPOSE_GROUP_JOB } from "@/lib/jobs/kinds";
import { runDueJobs, type JobHandlers } from "@/lib/jobs/runner";
import { saveRating, setComment } from "@/lib/reports/store";
import { confirmDraftPlacements, listWorkItems, placeWorkItem, setDeliveryLane } from "./store";
import type { WorkItem } from "./view";

let handle: DbHandle;
const made: string[] = [];
/** Every group title here carries this, so the groups can be found and removed. */
const marker = ` [${randomUUID().slice(0, 8)}]`;
const HEADINGS = `Word loses heading styles${marker}`;
const BLOCKED = `Word export never produces a file${marker}`;
const EMAILED = `Citations lose their links${marker}`;
const words = WORD_REPORTS.map((report) => report.reference);
/** Hale Law's report (the third), which the triager holds back from the headings group. */
const HELD = words[2] as string;
const later = new Date(Date.now() + 60_000);
const handlers: JobHandlers = {
  [PROPOSE_GROUP_JOB]: createProposeGroupHandler(async () => fakeGrouper),
};
const RULES = [
  { commentIncludes: ["heading", "outline", "section titles", "navigation pane"], step: { group: HEADINGS } },
  { commentIncludes: ["never get the file", "download never starts"], step: { group: BLOCKED } },
  { commentIncludes: ["citation"], step: { group: EMAILED } },
];

beforeAll(async () => {
  handle = connect(process.env.DATABASE_URL);
  await handle.db.delete(reports).where(like(reports.reference, "ESQ-W0RD%"));
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    expect(await seedWordReports(client, {})).toEqual({ inserted: 11 });
  } finally {
    await client.end();
  }
  const seeded = await handle.db.select({ id: reports.id }).from(reports).where(inArray(reports.reference, words));
  made.push(...seeded.map((report) => report.id));
});

afterAll(async () => {
  fakeGrouperControl.reset();
  fakeEmailReaderControl.reset();
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, `%${marker}`));
  await handle.close();
});

/** Uses the Inbox for these reports: AI (the scripted fake) is asked for each one's group. */
async function proposeFor(ids: readonly string[]): Promise<number> {
  fakeGrouperControl.setScript([], { rules: RULES });
  let ran = 0;
  for (const reportId of ids) ran += (await runDueJobs(handle.db, handlers, { now: later, reportId })).ran;
  return ran;
}

const sorted = (values: Iterable<string>) => [...values].sort();
const referencesOf = (items: readonly WorkItem[]) => items.flatMap((item) => item.reports.map((report) => report.reference));
const reviewed = (review: GroupReview, title: string) =>
  review.groups.find((group) => group.title === title) as ReviewGroup;

/**
 * The board as each staff role is given it, with every report in the database
 * and what the group review says about each one. The group review is no place
 * of its own any more: whatever it says, the report is on the board.
 */
async function account() {
  const [all, owner, triager, review] = await Promise.all([
    handle.db.select({ reference: reports.reference }).from(reports).where(isNull(reports.archivedAt)),
    listWorkItems(handle.db, "product_owner"),
    listWorkItems(handle.db, "triager"),
    getGroupReview(handle.db),
  ]);
  const rows = [...review.groups.flatMap((group) => group.rows), ...review.standAlone];
  return {
    all: all.map((report) => report.reference),
    owner,
    triager,
    review,
    /** The card a report is on: "group" inside an approved group's card, "report" on its own. */
    cardOf: (reference: string) =>
      owner.filter((item) => item.reports.some((report) => report.reference === reference)).map((item) => item.kind),
    /** What the group review says of a report: proposed, held or member. Undefined when it lists it nowhere. */
    reviewOf: (reference: string) => rows.find((row) => row.reference === reference)?.state,
  };
}

/** Invariant 1: every active report is on the board, on exactly one card. */
function expectEachReportOnce(state: Awaited<ReturnType<typeof account>>): void {
  const shown = referencesOf(state.owner);
  expect(shown.length).toBe(new Set(shown).size);
  expect(sorted(shown)).toEqual(sorted(state.all));
  // The group review's own members are the group cards' reports, report for report.
  const members = state.review.groups.flatMap((group) => group.rows).filter((row) => row.state === "member");
  expect(sorted(members.map((row) => row.reference))).toEqual(
    sorted(referencesOf(state.owner.filter((item) => item.kind === "group"))),
  );
}

/**
 * Invariant 2: across every lane the board's reports are distinct, its report
 * counts add up to the reports shown, and each item counts a firm, and that
 * firm's revenue, once. Invariant 3: both staff roles are given the same
 * cards, reports, counts and lanes, a draft included.
 */
async function expectBoardCountsEachOnce(state: Awaited<ReturnType<typeof account>>): Promise<void> {
  for (const items of [state.owner, state.triager]) {
    const shown = referencesOf(items);
    expect(shown.length).toBe(new Set(shown).size);
    expect(items.reduce((sum, item) => sum + item.counts.reports, 0)).toBe(shown.length);
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  }
  for (const item of state.owner) {
    const own = item.reports.map((report) => report.reference);
    expect(item.counts.reports).toBe(own.length);
    const firms = await handle.db.execute<{ firms: number; cents: number }>(sql`
      select count(*)::int as firms, coalesce(sum(f.monthly_recurring_revenue_cents), 0)::int as cents
        from firms f
       where f.id in (select r.firm_id from reports r where r.reference in ${own})`);
    expect({ key: item.key, firms: item.counts.firms, cents: item.counts.monthlyRecurringRevenueCents }).toEqual({
      key: item.key,
      firms: firms.rows[0]?.firms,
      cents: firms.rows[0]?.cents,
    });
  }
  const comparable = (item: WorkItem) => ({
    key: item.key,
    reports: item.reports,
    counts: item.counts,
    lane: item.lane,
    savedLane: item.savedLane,
    draft: item.draft,
  });
  expect(state.triager.map(comparable)).toEqual(state.owner.map(comparable));
}

const wordItems = (items: readonly WorkItem[]) =>
  items.filter((item) => item.reports.some((report) => words.includes(report.reference)));
const groupIdOf = (state: Awaited<ReturnType<typeof account>>, title: string) => reviewed(state.review, title).id;

describe("every report is accounted for once (real Postgres, AI fake: not evidence of classification)", () => {
  it("seeded raw: each of the eleven is already a card of its own, before any grouping job has run", async () => {
    const state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);

    for (const reference of words) {
      expect(state.cardOf(reference)).toEqual(["report"]);
      // The group review has nothing to say about it yet.
      expect(state.reviewOf(reference)).toBeUndefined();
    }
    for (const items of [state.owner, state.triager]) {
      const cards = wordItems(items);
      expect(cards).toHaveLength(11);
      for (const card of cards) {
        expect(card).toMatchObject({ kind: "report", lane: "needs_decision", draft: false, locked: false });
        expect(card.counts).toMatchObject({ reports: 1, firms: 1 });
      }
    }
    const waiting = await handle.db
      .select({ state: jobs.state })
      .from(jobs)
      .where(sql`${jobs.kind} = ${PROPOSE_GROUP_JOB} and ${jobs.reportId} in ${made}`);
    expect(waiting.map((job) => job.state)).toEqual(Array.from({ length: 11 }, () => "pending"));
  });

  it("proposed, before any approval: still eleven cards; a proposal groups nothing on the board", async () => {
    expect(await proposeFor(made)).toBe(11);
    const state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);

    for (const reference of words) {
      expect(state.cardOf(reference)).toEqual(["report"]);
      expect(state.reviewOf(reference)).toBe("proposed");
    }
    expect(wordItems(state.owner)).toHaveLength(11);
    const headings = reviewed(state.review, HEADINGS);
    const blocked = reviewed(state.review, BLOCKED);
    expect([headings.status, blocked.status]).toEqual(["proposed", "proposed"]);
    // Neither unapproved group is a card.
    for (const group of [headings, blocked]) {
      expect(state.owner.some((item) => item.groupId === group.id)).toBe(false);
    }
  });

  it("partly approved: the approved group collapses to one card; the held report and the unapproved group's reports stay cards of their own", async () => {
    const before = await account();
    expect(
      await approveGroup(handle.db, {
        groupId: groupIdOf(before, HEADINGS),
        excluded: [HELD],
        personaId: "triager",
      }),
    ).toEqual({ status: "ok" });
    const state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);

    const joined = words.slice(0, 9).filter((reference) => reference !== HELD);
    for (const reference of joined) expect(state.cardOf(reference)).toEqual(["group"]);
    // Held back from the group: still on the board, once, as its own card.
    expect(state.cardOf(HELD)).toEqual(["report"]);
    expect(state.reviewOf(HELD)).toBe("held");
    for (const reference of words.slice(9)) expect(state.cardOf(reference)).toEqual(["report"]);

    // One group card and three single cards cover all eleven.
    const items = wordItems(state.owner);
    expect(items).toHaveLength(4);
    expect(sorted(referencesOf(items))).toEqual(sorted(words));
    // Eight reports from seven firms: Bell & Reed sent two and counts once, $500 once. Hale Law is held.
    expect(items[0]).toMatchObject({
      kind: "group",
      title: HEADINGS,
      lane: "needs_decision",
      counts: { reports: 8, firms: 7, monthlyRecurringRevenueCents: 3_500_00 },
    });
    expect(items[0]?.reports.map((report) => report.reference)).toEqual(joined);
  });

  it("fully decided: each of the eleven is on the board exactly once, for the triager and the owner alike", async () => {
    const before = await account();
    await approveGroup(handle.db, { groupId: groupIdOf(before, BLOCKED), excluded: [], personaId: "triager" });
    // The held report is decided on its own: it stands alone.
    expect(
      await placeReport(handle.db, { reference: HELD, placement: { kind: "stand_alone" }, personaId: "triager" }),
    ).toEqual({ status: "ok" });

    const state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);
    for (const items of [state.owner, state.triager]) {
      const shown = referencesOf(wordItems(items));
      expect(sorted(shown)).toEqual(sorted(words));
      expect(wordItems(items).map((item) => [item.title, item.counts.reports, item.counts.firms])).toEqual([
        [HEADINGS, 8, 7],
        [BLOCKED, 2, 2],
        [expect.any(String), 1, 1],
      ]);
    }
    expect(state.cardOf(HELD)).toEqual(["report"]);
    expect(wordItems(state.owner).reduce((sum, item) => sum + item.counts.reports, 0)).toBe(11);
  });

  it("an original, its emailed follow-up and an unknown sender's email are three reports, each once, from one firm", async () => {
    const inbound = "feedback@in-stride.example";
    // Owen Bell of Bell & Reed rates in Esquire, then writes in citing the reference; a stranger writes in too.
    const { report: original } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "not_good",
      source: "form",
      conversationId: randomUUID(),
      attorneyId: demoAttorneys({})[1]?.id,
    });
    made.push(original.id);
    await setComment(handle.db, {
      reference: original.reference,
      comment: "Every citation lost its link.",
      source: "written",
    });
    const email = (over: Partial<ReceivedEmail>): ReceivedEmail => ({
      emailId: randomUUID(),
      from: "Owen Bell <owen.bell@bell-reed.example>",
      to: [inbound],
      receivedFor: [inbound],
      subject: "Citations",
      text: "The citation links are still gone.",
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
    const [followUp, unknown] = emailed as [Report, Report];
    expect(followUp).toMatchObject({ followUpOf: original.id });
    expect(unknown).toMatchObject({ unknownSender: true, firmId: null });
    const three = [original, followUp, unknown];

    // Each is a card of its own at once; the unknown sender counts for no firm and no revenue.
    let state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);
    for (const report of three) expect(state.cardOf(report.reference)).toEqual(["report"]);
    expect(state.owner.find((item) => item.key === `report:${unknown.reference}`)?.counts).toEqual({
      reports: 1,
      firms: 0,
      monthlyRecurringRevenueCents: 0,
    });

    await proposeFor(three.map((report) => report.id));
    state = await account();
    expectEachReportOnce(state);
    for (const report of three) expect(state.cardOf(report.reference)).toEqual(["report"]);

    await approveGroup(handle.db, { groupId: groupIdOf(state, EMAILED), excluded: [], personaId: "triager" });
    state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);
    const item = state.owner.find((candidate) => candidate.title === EMAILED);
    // Three reports; Bell & Reed once, $500 once; the unknown sender counts for no firm.
    expect(item?.counts).toEqual({ reports: 3, firms: 1, monthlyRecurringRevenueCents: 500_00 });
    expect(item?.reports.map((report) => [report.reference, report.firmName])).toEqual([
      [original.reference, "Bell & Reed"],
      [followUp.reference, "Bell & Reed"],
      [unknown.reference, null],
    ]);
    for (const report of three) expect(state.cardOf(report.reference)).toEqual(["group"]);
  });

  it("in every lane, a draft included: the reports stay distinct and both staff roles are given the same board", async () => {
    const start = await account();
    const key = (title: string) => start.owner.find((item) => item.title === title)?.key as string;
    const alone = start.owner.find((item) => item.reports[0]?.reference === HELD)?.key as string;
    const place = (item: string, lane: "not_now" | "backlog" | "to_do") =>
      placeWorkItem(handle.db, { key: item, lane, personaId: "product_owner" });
    try {
      // Declined, a confirmed plan moved on by delivery to Done, and a draft nobody has confirmed.
      expect(await place(key(HEADINGS), "not_now")).toEqual({ status: "ok" });
      expect(await place(key(BLOCKED), "backlog")).toEqual({ status: "ok" });
      expect(await confirmDraftPlacements(handle.db, [key(BLOCKED)])).toBe(1);
      expect(await setDeliveryLane(handle.db, { key: key(BLOCKED), lane: "completed" })).toEqual({ status: "ok" });
      expect(await place(alone, "to_do")).toEqual({ status: "ok" });

      const state = await account();
      expectEachReportOnce(state);
      await expectBoardCountsEachOnce(state);
      const lanes = (items: readonly WorkItem[]) =>
        Object.fromEntries(
          items
            .filter((item) => [key(HEADINGS), key(BLOCKED), key(EMAILED), alone].includes(item.key))
            .map((item) => [item.title === HEADINGS || item.title === BLOCKED || item.title === EMAILED ? item.title : "held report", `${item.lane}${item.draft ? " (draft)" : ""}`]),
        );
      expect(lanes(state.owner)).toEqual({
        [HEADINGS]: "not_now",
        [BLOCKED]: "completed",
        [EMAILED]: "needs_decision",
        "held report": "to_do (draft)",
      });
      expect(lanes(state.triager)).toEqual(lanes(state.owner));
      // All eleven Word reports are still there once each, whichever lane their item is in.
      for (const items of [state.owner, state.triager]) {
        expect(sorted(referencesOf(wordItems(items)))).toEqual(sorted(words));
      }
    } finally {
      const ids = await handle.db
        .select({ id: workItemPlacements.id })
        .from(workItemPlacements)
        .leftJoin(feedbackGroups, eq(feedbackGroups.id, workItemPlacements.groupId))
        .where(sql`${feedbackGroups.title} like ${`%${marker}`} or ${workItemPlacements.reportId} in ${made}`);
      if (ids.length > 0) {
        await handle.db.delete(workItemPlacements).where(inArray(workItemPlacements.id, ids.map((row) => row.id)));
      }
    }
  });
});
