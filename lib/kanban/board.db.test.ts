// The Kanban's work items and placements against the real local Postgres with
// the demo data seeded. Removes only the reports and groups it made.
import { randomUUID } from "node:crypto";
import { inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { feedbackGroups, reports, type Report } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { placeReport } from "@/lib/groups/store";
import { saveRating, setComment } from "@/lib/reports/store";
import { addInternalUpvote, escalate } from "@/lib/triage/internal";
import {
  confirmDraftPlacements,
  discardDraftPlacements,
  getBoardReport,
  listWorkItems,
  placeWorkItem,
  setDeliveryLane,
} from "./store";
import type { WorkItem } from "./view";

let handle: DbHandle;
const made: string[] = [];
/** Every group title here carries this, so the groups can be found and removed. */
const marker = ` [${randomUUID().slice(0, 8)}]`;
const attorneys = demoAttorneys({});
/** The seeded attorney by place in the demo data: 0 Northline (trial), 1 and 2 Bell & Reed, 3 Hale Law, 10 Greybridge. */
const attorneyAt = (index: number) => attorneys[index]?.id as string;
const TRIAGER = "triager";
const OWNER = "product_owner";

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

afterAll(async () => {
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.db.delete(feedbackGroups).where(like(feedbackGroups.title, `%${marker}`));
  await handle.close();
});

async function report(comment: string | null, attorneyId?: string): Promise<Report> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId,
  });
  made.push(report.id);
  if (comment !== null) {
    await setComment(handle.db, { reference: report.reference, comment, source: "written" });
  }
  return report;
}

/** A feedback group a triager made by hand from these reports; its id. */
async function group(title: string, members: Report[]): Promise<string> {
  for (const member of members) {
    const placement =
      member === members[0]
        ? ({ kind: "new_group", title: title + marker } as const)
        : ({ kind: "group", groupId: await groupId(title) } as const);
    expect(
      await placeReport(handle.db, { reference: member.reference, placement, personaId: TRIAGER }),
    ).toEqual({ status: "ok" });
  }
  return groupId(title);
}

async function groupId(title: string): Promise<string> {
  const [row] = await handle.db
    .select({ id: feedbackGroups.id })
    .from(feedbackGroups)
    .where(like(feedbackGroups.title, title + marker));
  return row?.id as string;
}

async function standAlone(member: Report): Promise<void> {
  await placeReport(handle.db, {
    reference: member.reference,
    placement: { kind: "stand_alone" },
    personaId: TRIAGER,
  });
}

/** The board as a role sees it, narrowed to the work items this file made. */
async function board(viewer: "product_owner" | "triager"): Promise<Map<string, WorkItem>> {
  const items = await listWorkItems(handle.db, viewer);
  return new Map(items.map((item) => [item.key, item]));
}

describe("work items on the Kanban (real Postgres)", () => {
  it("are approved feedback groups, one card each, and every other report as a card of its own, each counted by distinct firm with revenue once per firm", async () => {
    // Bell & Reed twice ($500 once), Hale Law ($500), Greybridge ($18,000).
    const members = [
      await report("Headings came through as body text.", attorneyAt(1)),
      await report("Same here, no heading styles.", attorneyAt(2)),
      await report("Headings lost.", attorneyAt(3)),
      await report("Heading styles gone in Word.", attorneyAt(10)),
    ];
    const id = await group("Word lost headings", members);
    const alone = await report("Two files were skipped.", attorneyAt(0));
    await standAlone(alone);
    const undecided = await report("Nobody has triaged this one.", attorneyAt(3));

    // Staff votes on two of the group's reports: the triager on both, the owner on one.
    await addInternalUpvote(handle.db, { reference: members[0]!.reference, personaId: TRIAGER });
    await addInternalUpvote(handle.db, { reference: members[0]!.reference, personaId: OWNER });
    await addInternalUpvote(handle.db, { reference: members[3]!.reference, personaId: TRIAGER });

    const items = await board("product_owner");
    expect(items.get(`group:${id}`)).toMatchObject({
      kind: "group",
      groupId: id,
      title: `Word lost headings${marker}`,
      counts: { reports: 4, firms: 3, monthlyRecurringRevenueCents: 19_000_00 },
      // Two staff members support it; the triager's two votes count once.
      internalUpvotes: 2,
      urgent: false,
      lane: "needs_decision",
      draft: false,
    });
    expect(items.get(`group:${id}`)?.reports.map((row) => row.reference)).toEqual(
      members.map((member) => member.reference),
    );
    expect(items.get(`report:${alone.reference}`)).toMatchObject({
      kind: "report",
      groupId: null,
      title: "Two files were skipped",
      counts: { reports: 1, firms: 1, monthlyRecurringRevenueCents: 0 },
      internalUpvotes: 0,
      lane: "needs_decision",
      draft: false,
      reports: [{ reference: alone.reference, firmName: "Northline Legal" }],
    });
    // A report nobody has decided on is a card of its own from the moment it arrives.
    expect(items.get(`report:${undecided.reference}`)).toMatchObject({
      kind: "report",
      groupId: null,
      title: "Nobody has triaged this one",
      counts: { reports: 1, firms: 1, monthlyRecurringRevenueCents: 500_00 },
      lane: "needs_decision",
      draft: false,
      reports: [{ reference: undecided.reference, firmName: "Hale Law" }],
    });
    // A report in an approved group is on the board once, inside its group's card.
    for (const member of members) expect(items.has(`report:${member.reference}`)).toBe(false);
    const shown = [...items.values()].flatMap((item) => item.reports.map((row) => row.reference));
    expect(shown.length).toBe(new Set(shown).size);
  });

  it("keeps staff votes out of every demand figure, and marks the viewer's own vote", async () => {
    const alone = await report("The export stalls.", attorneyAt(10));
    await standAlone(alone);
    const key = `report:${alone.reference}`;
    const before = (await board("product_owner")).get(key);
    expect(before).toMatchObject({ internalUpvotes: 0 });

    await addInternalUpvote(handle.db, { reference: alone.reference, personaId: TRIAGER });
    await addInternalUpvote(handle.db, { reference: alone.reference, personaId: OWNER });

    const after = (await board("product_owner")).get(key);
    expect(after?.internalUpvotes).toBe(2);
    expect(after?.hasVoted).toBe(true);
    // One staff member's vote taken alone: counted once, and marked for that viewer only.
    const single = await report("Only the triager supports this.", attorneyAt(10));
    await addInternalUpvote(handle.db, { reference: single.reference, personaId: TRIAGER });
    expect((await board("triager")).get(`report:${single.reference}`)).toMatchObject({ internalUpvotes: 1, hasVoted: true });
    expect((await board("product_owner")).get(`report:${single.reference}`)).toMatchObject({
      internalUpvotes: 1,
      hasVoted: false,
    });
    expect(after?.counts).toEqual(before?.counts);
    expect(after?.counts).toEqual({ reports: 1, firms: 1, monthlyRecurringRevenueCents: 18_000_00 });
    expect(after?.lane).toBe(before?.lane);
  });

  it("carry the urgent cue when any report of a group, or the lone report, is escalated, and the report opened from the board shows the escalation", async () => {
    const quiet = await report("Headings missing.", attorneyAt(1));
    const flagged = await report("Headings missing in a filing due today.", attorneyAt(3));
    const id = await group("Urgent headings", [quiet, flagged]);
    const alone = await report("An amendment was skipped.", attorneyAt(0));
    await standAlone(alone);
    const calm = await report("Minor typo.", attorneyAt(1));
    await standAlone(calm);

    expect((await board("triager")).get(`group:${id}`)?.urgent).toBe(false);

    await escalate(handle.db, {
      reference: flagged.reference,
      personaId: TRIAGER,
      reason: "A filing deadline is at risk.",
    });
    await escalate(handle.db, {
      reference: alone.reference,
      personaId: TRIAGER,
      reason: "The omitted amendment may change the deadline.",
    });

    for (const viewer of ["triager", "product_owner"] as const) {
      const items = await board(viewer);
      expect(items.get(`group:${id}`)).toMatchObject({
        urgent: true,
        reports: [
          { reference: quiet.reference, urgent: false },
          { reference: flagged.reference, urgent: true },
        ],
      });
      expect(items.get(`report:${alone.reference}`)?.urgent).toBe(true);
      expect(items.get(`report:${calm.reference}`)?.urgent).toBe(false);
      // The card carries only the fact; the reason is not on the board.
      expect(JSON.stringify([...items.values()])).not.toContain("filing deadline");
    }

    const opened = await getBoardReport(handle.db, "product_owner", flagged.reference);
    expect(opened?.item.key).toBe(`group:${id}`);
    expect(opened?.card.internal.escalation).toMatchObject({
      requestedBy: "Tomas Reyes",
      reason: "A filing deadline is at risk.",
    });
    const lone = await getBoardReport(handle.db, "triager", alone.reference);
    expect(lone?.item.key).toBe(`report:${alone.reference}`);
    expect(lone?.card.internal.escalation?.reason).toBe("The omitted amendment may change the deadline.");
    // The unescalated member of the urgent group shows no escalation of its own.
    expect((await getBoardReport(handle.db, "triager", quiet.reference))?.card.internal.escalation).toBeNull();
  });

  it("finds the card of any report, triaged or not, and none for a reference no report has", async () => {
    const undecided = await report("Not triaged.", attorneyAt(1));
    const opened = await getBoardReport(handle.db, "product_owner", undecided.reference);
    expect(opened?.item.key).toBe(`report:${undecided.reference}`);
    expect(await getBoardReport(handle.db, "product_owner", "ESQ-00000000")).toBeNull();
  });
});

describe("placing work items (real Postgres)", () => {
  async function loneItem(comment: string): Promise<string> {
    const alone = await report(comment, attorneyAt(3));
    await standAlone(alone);
    return `report:${alone.reference}`;
  }
  const place = (key: string, lane: "needs_decision" | "not_now" | "backlog" | "to_do") =>
    placeWorkItem(handle.db, { key, lane, personaId: OWNER });

  it("saves Declined at once, for every staff member", async () => {
    const key = await loneItem("Hold me.");
    expect(await place(key, "not_now")).toEqual({ status: "ok" });
    expect((await board("product_owner")).get(key)).toMatchObject({ lane: "not_now", draft: false });
    expect((await board("triager")).get(key)).toMatchObject({ lane: "not_now", draft: false });

    // Returning it to Needs decision is saved the same way.
    expect(await place(key, "needs_decision")).toEqual({ status: "ok" });
    expect((await board("triager")).get(key)).toMatchObject({ lane: "needs_decision", draft: false });
  });

  it("shows a placement nobody has confirmed as a draft to both staff roles, over the saved lane", async () => {
    const key = await loneItem("Plan me.");
    expect(await place(key, "to_do")).toEqual({ status: "ok" });

    for (const viewer of ["product_owner", "triager"] as const) {
      expect((await board(viewer)).get(key)).toMatchObject({
        lane: "to_do",
        draft: true,
        savedLane: "needs_decision",
      });
    }

    // Once confirmed, it is a saved decision.
    expect(await confirmDraftPlacements(handle.db, [key])).toBe(1);
    expect((await board("triager")).get(key)).toMatchObject({ lane: "to_do", draft: false });
    expect((await board("product_owner")).get(key)).toMatchObject({ lane: "to_do", draft: false });
    expect(await confirmDraftPlacements(handle.db, [key])).toBe(0);
  });

  it("keeps the saved lane under a draft move out of Declined, and restores it when drafts are discarded", async () => {
    const held = await loneItem("Held, then drafted.");
    const fresh = await loneItem("Drafted only.");
    await place(held, "not_now");
    await place(held, "backlog");
    await place(fresh, "backlog");

    expect((await board("product_owner")).get(held)).toMatchObject({ lane: "backlog", draft: true, savedLane: "not_now" });
    expect((await board("triager")).get(held)).toMatchObject({ lane: "backlog", draft: true, savedLane: "not_now" });

    expect(await discardDraftPlacements(handle.db)).toBeGreaterThanOrEqual(2);
    const after = await board("product_owner");
    expect(after.get(held)).toMatchObject({ lane: "not_now", draft: false });
    expect(after.get(fresh)).toMatchObject({ lane: "needs_decision", draft: false });
  });

  it("lets delivery status set planned, in progress and completed on a placed item, after which the board cannot move it", async () => {
    const key = await loneItem("Deliver me.");
    expect(await setDeliveryLane(handle.db, { key, lane: "in_progress" })).toEqual({ status: "not_placed" });

    await place(key, "to_do");
    expect(await setDeliveryLane(handle.db, { key, lane: "backlog" })).toEqual({ status: "ok" });
    expect((await board("triager")).get(key)).toMatchObject({ lane: "backlog", draft: false, locked: false });

    expect(await setDeliveryLane(handle.db, { key, lane: "in_progress" })).toEqual({ status: "ok" });
    expect((await board("triager")).get(key)).toMatchObject({ lane: "in_progress", locked: true });
    expect(await place(key, "not_now")).toEqual({ status: "locked" });
    expect(await place(key, "needs_decision")).toEqual({ status: "locked" });

    expect(await setDeliveryLane(handle.db, { key, lane: "completed" })).toEqual({ status: "ok" });
    expect((await board("product_owner")).get(key)).toMatchObject({ lane: "completed", draft: false, locked: true });
  });

  it("places any card, an untriaged report and a triager's placement included, but not a grouped report or a made-up key", async () => {
    const member = await report("In a group.", attorneyAt(1));
    const id = await group("Placed group", [member]);
    const undecided = await report("Undecided.", attorneyAt(1));

    expect(await place(`group:${id}`, "not_now")).toEqual({ status: "ok" });
    expect((await board("triager")).get(`group:${id}`)?.lane).toBe("not_now");

    // A report nobody has triaged is actionable at once, by either staff role.
    expect(
      await placeWorkItem(handle.db, { key: `report:${undecided.reference}`, lane: "not_now", personaId: TRIAGER }),
    ).toEqual({ status: "ok" });
    expect((await board("product_owner")).get(`report:${undecided.reference}`)).toMatchObject({
      lane: "not_now",
      draft: false,
    });

    for (const key of [
      `report:${member.reference}`,
      "report:ESQ-00000000",
      `group:${randomUUID()}`,
      "group:nonsense",
      "nonsense",
    ]) {
      expect(await place(key, "not_now")).toEqual({ status: "not_found" });
    }
  });
});
