// Every report is accounted for, once: against the real local Postgres with
// the demo data seeded, the eleven Word reports seeded raw, and the
// controllable fake for the grouping model. The fake answers as scripted, so
// this is evidence of what the board and the group review hold and count at
// each stage of approval, not of how the real model groups a report.
// Removes only the reports and groups it made.
import { randomUUID } from "node:crypto";
import { eq, inArray, like, sql } from "drizzle-orm";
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
 * Where every report in the database stands. The five places come from what
 * staff are shown (the board and the group review); the last one also needs
 * the reports nobody has been shown yet, read from the tables directly: no
 * placement, and no proposal that is still open.
 */
async function account() {
  const [all, owner, triager, review, untouched, grouped] = await Promise.all([
    handle.db.select({ reference: reports.reference }).from(reports),
    listWorkItems(handle.db, "product_owner"),
    listWorkItems(handle.db, "triager"),
    getGroupReview(handle.db),
    handle.db.execute<{ reference: string }>(sql`
      select r.reference from reports r
       where not exists (select 1 from report_groupings g where g.report_id = r.id)
         and not exists (select 1 from group_proposals p
                          where p.report_id = r.id and p.status in ('proposed', 'held'))`),
    handle.db.execute<{ placed: number }>(sql`select count(*)::int as placed from report_groupings`),
  ]);
  const rows = review.groups.flatMap((group) => group.rows);
  const places = {
    /** In the work item of an approved feedback group. */
    groupWorkItem: referencesOf(owner.filter((item) => item.kind === "group")),
    /** A work item of its own: a staff member decided it stands alone. */
    standAloneWorkItem: referencesOf(owner.filter((item) => item.kind === "report")),
    /** Proposed by AI for a group, approved or not, and not decided. */
    proposedForGroup: rows.filter((row) => row.state === "proposed").map((row) => row.reference),
    /** Held back from a group by a staff member for individual review. */
    held: [...rows, ...review.standAlone].filter((row) => row.state === "held").map((row) => row.reference),
    /** Undecided: AI proposes it stand alone, or has proposed nothing that is still open. */
    undecided: [
      ...review.standAlone.filter((row) => row.state === "proposed").map((row) => row.reference),
      ...untouched.rows.map((row) => row.reference),
    ],
  };
  return {
    all: all.map((report) => report.reference),
    owner,
    triager,
    review,
    places,
    /** How many reports a staff member has placed, in a group or alone. */
    placed: grouped.rows[0]?.placed ?? -1,
    of: (reference: string) =>
      Object.entries(places).flatMap(([place, references]) =>
        references.filter((candidate) => candidate === reference).map(() => place),
      ),
  };
}

/** Invariant 1: no report is in two places, and none is in none. */
function expectEachReportOnce(state: Awaited<ReturnType<typeof account>>): void {
  const placed = Object.values(state.places).flat();
  expect(placed.length).toBe(new Set(placed).size);
  expect(sorted(placed)).toEqual(sorted(state.all));
  // The group review's own members are the board's work items, report for report.
  const members = state.review.groups.flatMap((group) => group.rows).filter((row) => row.state === "member");
  expect(sorted(members.map((row) => row.reference))).toEqual(sorted(state.places.groupWorkItem));
  expect(
    sorted(state.review.standAlone.filter((row) => row.state === "member").map((row) => row.reference)),
  ).toEqual(sorted(state.places.standAloneWorkItem));
}

/**
 * Invariant 2: across every lane the board's reports are distinct, its report
 * counts add up to the reports staff have placed, and each item counts a firm,
 * and that firm's revenue, once. Invariant 5: the triager is shown the same
 * work items and reports as the owner, differing only where the owner has a draft.
 */
async function expectBoardCountsEachOnce(state: Awaited<ReturnType<typeof account>>): Promise<void> {
  for (const items of [state.owner, state.triager]) {
    const shown = referencesOf(items);
    expect(shown.length).toBe(new Set(shown).size);
    expect(items.reduce((sum, item) => sum + item.counts.reports, 0)).toBe(state.placed);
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
  const comparable = (item: WorkItem) => ({ key: item.key, reports: item.reports, counts: item.counts });
  expect(state.triager.map(comparable)).toEqual(state.owner.map(comparable));
  for (const [index, seen] of state.triager.entries()) {
    const owners = state.owner[index] as WorkItem;
    expect(seen.draft).toBe(false);
    // The triager is shown the confirmed lane; only an owner's draft may differ from it.
    expect(seen.lane).toBe(owners.savedLane);
    if (!owners.draft) expect(owners.lane).toBe(seen.lane);
  }
}

const wordItems = (items: readonly WorkItem[]) =>
  items.filter((item) => item.reports.some((report) => words.includes(report.reference)));
const groupIdOf = (state: Awaited<ReturnType<typeof account>>, title: string) => reviewed(state.review, title).id;

describe("every report is accounted for once (real Postgres, AI fake: not evidence of classification)", () => {
  it("seeded raw: the board shows none of the eleven and neither does the group review; all are awaiting AI's proposal", async () => {
    const state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);

    // Nothing is lost: each of the eleven exists, undecided, with its group job waiting.
    for (const reference of words) expect(state.of(reference)).toEqual(["undecided"]);
    expect(wordItems(state.owner)).toEqual([]);
    expect(wordItems(state.triager)).toEqual([]);
    const listed = [...state.review.groups.flatMap((group) => group.rows), ...state.review.standAlone];
    expect(listed.filter((row) => words.includes(row.reference))).toEqual([]);
    const waiting = await handle.db
      .select({ state: jobs.state })
      .from(jobs)
      .where(sql`${jobs.kind} = ${PROPOSE_GROUP_JOB} and ${jobs.reportId} in ${made}`);
    expect(waiting.map((job) => job.state)).toEqual(Array.from({ length: 11 }, () => "pending"));
    // The review's one sign of them is its count of jobs still waiting.
    expect(state.review.waitingJobs).toBeGreaterThanOrEqual(11);
  });

  it("proposed, before any approval: the board still shows none; the group review lists all eleven as proposals in two unapproved groups", async () => {
    expect(await proposeFor(made)).toBe(11);
    const state = await account();
    expectEachReportOnce(state);
    await expectBoardCountsEachOnce(state);

    for (const reference of words) expect(state.of(reference)).toEqual(["proposedForGroup"]);
    expect(wordItems(state.owner)).toEqual([]);
    expect(wordItems(state.triager)).toEqual([]);
    const headings = reviewed(state.review, HEADINGS);
    const blocked = reviewed(state.review, BLOCKED);
    expect([headings.status, blocked.status]).toEqual(["proposed", "proposed"]);
    expect(headings.rows.map((row) => [row.reference, row.state])).toEqual(
      words.slice(0, 9).map((reference) => [reference, "proposed"]),
    );
    expect(blocked.rows.map((row) => [row.reference, row.state])).toEqual(
      words.slice(9).map((reference) => [reference, "proposed"]),
    );
    // Nothing has joined either group, so neither counts anything yet.
    for (const group of [headings, blocked]) {
      expect(group.counts).toEqual({ reports: 0, firms: 0, monthlyRecurringRevenueCents: 0 });
    }
  });

  it("partly approved: one group is one work item; the held report and the unapproved group are off the board and still in the review", async () => {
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
    for (const reference of joined) expect(state.of(reference)).toEqual(["groupWorkItem"]);
    // The rule as it stands: a held report is in no group and is no work item. It is not on
    // the board at all, and is listed only under its group in the group review, as held.
    expect(state.of(HELD)).toEqual(["held"]);
    for (const reference of words.slice(9)) expect(state.of(reference)).toEqual(["proposedForGroup"]);

    const items = wordItems(state.owner);
    expect(items).toHaveLength(1);
    // Eight reports from seven firms: Bell & Reed sent two and counts once, $500 once. Hale Law is held.
    expect(items[0]).toMatchObject({
      kind: "group",
      title: HEADINGS,
      lane: "needs_decision",
      counts: { reports: 8, firms: 7, monthlyRecurringRevenueCents: 3_500_00 },
    });
    expect(items[0]?.reports.map((report) => report.reference)).toEqual(joined);
    expect(reviewed(state.review, HEADINGS).rows.find((row) => row.reference === HELD)?.state).toBe("held");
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
    expect(state.of(HELD)).toEqual(["standAloneWorkItem"]);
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

    // Undecided first, each once.
    let state = await account();
    expectEachReportOnce(state);
    for (const report of three) expect(state.of(report.reference)).toEqual(["undecided"]);

    await proposeFor(three.map((report) => report.id));
    state = await account();
    expectEachReportOnce(state);
    for (const report of three) expect(state.of(report.reference)).toEqual(["proposedForGroup"]);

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
    for (const report of three) expect(state.of(report.reference)).toEqual(["groupWorkItem"]);
  });

  it("in every lane, a draft included: the reports stay distinct and the triager sees the same reports as the owner", async () => {
    const start = await account();
    const key = (title: string) => start.owner.find((item) => item.title === title)?.key as string;
    const alone = start.owner.find((item) => item.reports[0]?.reference === HELD)?.key as string;
    const place = (item: string, lane: "not_now" | "backlog" | "to_do") =>
      placeWorkItem(handle.db, { key: item, lane, personaId: "product_owner" });
    try {
      // A saved hold, a confirmed plan moved on by delivery to Completed, and a draft only the owner sees.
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
      expect(lanes(state.triager)).toEqual({
        [HEADINGS]: "not_now",
        [BLOCKED]: "completed",
        [EMAILED]: "needs_decision",
        "held report": "needs_decision",
      });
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
